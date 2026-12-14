package iam

import (
	"context"
	"encoding/json"
	"slices"
	"sync"
)

type requestAuthorizationCacheKey struct{}

type authorizationIdentity struct {
	authorizer *Authorizer
	identity   string
}

type requestAuthorizationCache struct {
	mu      sync.Mutex
	entries map[authorizationIdentity]*platformRoleSnapshot
}

type platformRoleSnapshot struct {
	once  sync.Once
	roles []*IAMRole
	err   error
}

// WithRequestAuthorizationCache scopes role reuse to one request, preserving fresh checks on the next request.
func WithRequestAuthorizationCache(ctx context.Context) context.Context {
	return context.WithValue(ctx, requestAuthorizationCacheKey{}, &requestAuthorizationCache{
		entries: make(map[authorizationIdentity]*platformRoleSnapshot),
	})
}

func (c *requestAuthorizationCache) platformRoles(ctx context.Context, a *Authorizer, id *Identity) ([]*IAMRole, error) {
	groups := append([]string{}, id.Groups...)
	slices.Sort(groups)
	identity, _ := json.Marshal(struct {
		Name, UID string
		Groups    []string
	}{id.Name, id.UID, slices.Compact(groups)})
	key := authorizationIdentity{authorizer: a, identity: string(identity)}
	c.mu.Lock()
	entry := c.entries[key]
	if entry == nil {
		entry = &platformRoleSnapshot{}
		c.entries[key] = entry
	}
	c.mu.Unlock()
	entry.once.Do(func() { entry.roles, entry.err = a.readPlatformRoles(ctx, id) })
	return entry.roles, entry.err
}
