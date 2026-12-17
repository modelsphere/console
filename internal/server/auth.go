package server

import (
	"context"
	"errors"
	"net"
	"net/http"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/modelsphere/console/internal/iam"
)

const (
	consoleAuthErrorHeader          = "X-Console-Auth-Error"
	consoleAuthErrorUnauthenticated = "unauthenticated"
)

// writeUnauthenticated marks Console-originated 401 responses so the web shell
// distinguishes session expiry from business 401s (such as API keys or old-password checks).
func writeUnauthenticated(w http.ResponseWriter) {
	w.Header().Set(consoleAuthErrorHeader, consoleAuthErrorUnauthenticated)
	writeError(w, http.StatusUnauthorized, "unauthenticated")
}

func (s *Server) writeActiveUserError(w http.ResponseWriter, user string, err error) {
	if apierrors.IsNotFound(err) {
		writeUnauthenticated(w)
		return
	}
	if s.log != nil {
		s.log.Warn("failed to load active user during authentication", "user", user, "err", err)
	}
	writeError(w, http.StatusServiceUnavailable, "authentication service temporarily unavailable")
}

func isTransientBackendError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) ||
		apierrors.IsTimeout(err) ||
		apierrors.IsServerTimeout(err) ||
		apierrors.IsServiceUnavailable(err) ||
		apierrors.IsTooManyRequests(err) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr)
}

type ctxKey int

const (
	identityKey ctxKey = iota
	activeUserKey
)

func withIdentity(ctx context.Context, id *iam.Identity) context.Context {
	return context.WithValue(ctx, identityKey, id)
}

// identityFrom returns the authenticated caller, or nil for anonymous requests.
func identityFrom(ctx context.Context) *iam.Identity {
	id, _ := ctx.Value(identityKey).(*iam.Identity)
	return id
}

// anonymousAdmin is the caller every request carries when auth.disabled is set.
// It is a synthetic identity, deliberately not a User CRD: nothing is looked up,
// so the mode works on a cluster where the iam CRDs were never installed.
// system:masters is what the authorizer short-circuits on, so the whole RBAC
// path stays wired up and simply always answers yes.
var anonymousAdmin = &iam.Identity{Name: "admin", Groups: []string{"system:masters"}}

// authenticate verifies the token on every request and stashes the caller in
// context. Public paths pass through anonymously; a guarded /api/* path with no
// valid token is rejected with a JSON 401 so the SPA's fetch layer sees an
// error envelope rather than the login HTML.
func (s *Server) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r = r.WithContext(iam.WithRequestAuthorizationCache(r.Context()))
		if s.cfg.Server.Auth.Disabled {
			next.ServeHTTP(w, r.WithContext(withIdentity(r.Context(), anonymousAdmin)))
			return
		}
		if s.signer != nil {
			if tok := bearerToken(r); tok != "" {
				if id, err := s.signer.Verify(tok); err == nil {
					next.ServeHTTP(w, r.WithContext(withIdentity(r.Context(), id)))
					return
				}
			}
		}
		if isPublic(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		writeUnauthenticated(w)
	})
}

func (s *Server) requirePasswordReset(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// There is no seeded password to rotate when nobody logs in.
		if s.cfg.Server.Auth.Disabled || (!strings.HasPrefix(r.URL.Path, "/api/") && !strings.HasPrefix(r.URL.Path, "/oapis/")) || isPasswordResetPath(r) {
			next.ServeHTTP(w, r)
			return
		}
		id := identityFrom(r.Context())
		if id == nil || s.store == nil {
			writeUnauthenticated(w)
			return
		}
		// Synthetic CLI identity signed with Console's own JWT secret (cluster-admin kubeconfig)
		// is not backed by a User CRD and is allowed on platform management APIs.
		if id.Name == "system:modelsphere-cli" && id.IsSystemMaster() && isStackOpsPath(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		u, err := s.store.GetUser(r.Context(), id.Name)
		if err != nil {
			s.writeActiveUserError(w, id.Name, err)
			return
		}
		if u.RequiresPasswordReset() {
			writeError(w, http.StatusForbidden, "请先修改初始密码")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), activeUserKey, u)))
	})
}

func isPasswordResetPath(r *http.Request) bool {
	return r.Method == http.MethodGet && r.URL.Path == "/oapis/console.modelsphere.dev/v1alpha1/me" ||
		r.Method == http.MethodPost && r.URL.Path == "/oapis/console.modelsphere.dev/v1alpha1/me/password"
}

func isStackOpsPath(path string) bool {
	return strings.HasPrefix(path, "/oapis/console.modelsphere.dev/v1alpha1/stack/") ||
		strings.HasPrefix(path, "/oapis/console.modelsphere.dev/v1alpha1/plugins/")
}

// bearerToken reads the token from the Authorization header, falling back to a
// `token` cookie (browser requests) -- the same two sources Global accepts.
func bearerToken(r *http.Request) string {
	if h := r.Header.Get("Authorization"); h != "" {
		if parts := strings.SplitN(h, " ", 2); len(parts) == 2 && parts[0] == "Bearer" {
			return parts[1]
		}
	}
	if c, err := r.Cookie("token"); err == nil {
		return c.Value
	}
	return ""
}

func isPublic(path string) bool {
	switch {
	case path == "/healthz", path == "/readyz", path == "/login":
		return true
	case path == "/oauth/token", strings.HasPrefix(path, "/.well-known/"):
		return true
	case !strings.HasPrefix(path, "/api/") && !strings.HasPrefix(path, "/oapis/") && !strings.HasPrefix(path, "/oauth/"):
		// SPA routes and static assets.
		return true
	}
	return false
}
