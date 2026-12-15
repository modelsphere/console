// URL contract for launching instance creation from the image registry.
//
// The registry page and the two creation forms live in separate plugins
// (registry / custom-service, while container instances live in the host
// Console). Plugins cannot import each other's source, so handoff goes purely
// through URL query parameters:
//
//   <create-route>?create=1&imageRef=<host/path:tag>&imageTag=<tag>
//                  &imageSource=public|hosted|external
//                  &namespace=<project>&clusterId=<cluster>
//
// Rules (shared by both sides and locked by unit tests):
//   - `create=1` is the feature switch; when absent, creation forms behave
//     identically to having no preset contract.
//   - `imageRef` must be a complete reference (including tag), and `imageTag`
//     must match the trailing tag verbatim. If either is missing, empty, or
//     mismatched, the whole preset is discarded rather than prefilling a
//     partial reference.
//   - `imageSource` only records provenance (public / hosted / external) and
//     does not alter fetch or versioning rules; missing or unknown values map
//     to an empty string while keeping the preset valid.
//   - `namespace` and `clusterId` are optional target hints. Callers must treat
//     them as suggestions and validate them against the live cluster/project
//     lists instead of assuming they exist.
//   - Parameters are encoded with URLSearchParams; consumers strip the
//     contract-only parameters once read so page reloads do not re-trigger it.

export type CreateInstanceTarget = 'container' | 'application'

export type CreateInstanceImageSource = 'public' | 'hosted' | 'external'

export interface CreateInstancePreset {
  /** Complete image reference: `host/path:tag`. */
  imageRef: string
  /** Trailing tag of the image reference. */
  tag: string
  /** Provenance hint; empty string when absent or unknown. */
  source: CreateInstanceImageSource | ''
  /** Suggested target namespace/project (must be validated by the creation page). */
  namespace: string
  /** Suggested target cluster ID (must be validated by the creation page). */
  clusterId: string
}

/** Destination routes for the two creation forms; the host navigate helper prepends the active scope prefix. */
export const CREATE_INSTANCE_ROUTES: Readonly<Record<CreateInstanceTarget, string>> = {
  container: '/core.rise.io/v1/tenant/deployments',
  application: '/rise.io/v1/custom-service/services',
}

export const CREATE_INSTANCE_PARAM = 'create'
export const CREATE_INSTANCE_IMAGE_REF_PARAM = 'imageRef'
export const CREATE_INSTANCE_IMAGE_TAG_PARAM = 'imageTag'
export const CREATE_INSTANCE_IMAGE_SOURCE_PARAM = 'imageSource'
export const CREATE_INSTANCE_NAMESPACE_PARAM = 'namespace'
export const CREATE_INSTANCE_CLUSTER_PARAM = 'clusterId'

const SOURCES: readonly CreateInstanceImageSource[] = ['public', 'hosted', 'external']

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Splits `host[:port]/path:tag`. All three parts (host, path, tag) are
 * required; any missing component returns null so callers can treat the value
 * as not pullable.
 */
export function splitImageRef(ref: string): { registry: string; repository: string; tag: string } | null {
  const value = text(ref)
  if (!value) return null
  const slash = value.indexOf('/')
  if (slash <= 0 || slash === value.length - 1) return null
  const registry = value.slice(0, slash)
  const rest = value.slice(slash + 1)
  const colon = rest.lastIndexOf(':')
  if (colon <= 0 || colon === rest.length - 1) return null
  const repository = rest.slice(0, colon)
  const tag = rest.slice(colon + 1)
  if (!repository || !tag || tag.includes('/') || /\s/.test(value)) return null
  return { registry, repository, tag }
}

/** Returns true when the preset carries a complete image reference whose trailing tag matches `tag`. */
export function isValidCreateInstancePreset(preset: Pick<CreateInstancePreset, 'imageRef' | 'tag'>): boolean {
  const parts = splitImageRef(preset.imageRef)
  const tag = text(preset.tag)
  return !!parts && !!tag && parts.tag === tag
}

function sourceOf(value: string): CreateInstanceImageSource | '' {
  return (SOURCES as readonly string[]).includes(value) ? (value as CreateInstanceImageSource) : ''
}

/**
 * Builds the target URL for either creation entry point. Returns an empty
 * string when the preset is incomplete so callers disable the action instead of
 * navigating to an unprefilled form.
 */
export function buildCreateInstanceUrl(target: CreateInstanceTarget, preset: CreateInstancePreset): string {
  const route = CREATE_INSTANCE_ROUTES[target]
  if (!route) return ''
  if (!isValidCreateInstancePreset(preset)) return ''
  const params = new URLSearchParams()
  params.set(CREATE_INSTANCE_PARAM, '1')
  params.set(CREATE_INSTANCE_IMAGE_REF_PARAM, text(preset.imageRef))
  params.set(CREATE_INSTANCE_IMAGE_TAG_PARAM, text(preset.tag))
  const source = sourceOf(text(preset.source))
  if (source) params.set(CREATE_INSTANCE_IMAGE_SOURCE_PARAM, source)
  const namespace = text(preset.namespace)
  if (namespace) params.set(CREATE_INSTANCE_NAMESPACE_PARAM, namespace)
  const clusterId = text(preset.clusterId)
  if (clusterId) params.set(CREATE_INSTANCE_CLUSTER_PARAM, clusterId)
  return `${route}?${params.toString()}`
}

/**
 * Reads a preset on the creation page. Absent or malformed parameters return
 * null, matching the normal non-preset code path without extra feature flags.
 */
export function parseCreateInstancePreset(search: string): CreateInstancePreset | null {
  const params = new URLSearchParams(search || '')
  if (params.get(CREATE_INSTANCE_PARAM) !== '1') return null
  const imageRef = text(params.get(CREATE_INSTANCE_IMAGE_REF_PARAM))
  const tag = text(params.get(CREATE_INSTANCE_IMAGE_TAG_PARAM))
  if (!isValidCreateInstancePreset({ imageRef, tag })) return null
  return {
    imageRef,
    tag,
    source: sourceOf(text(params.get(CREATE_INSTANCE_IMAGE_SOURCE_PARAM))),
    namespace: text(params.get(CREATE_INSTANCE_NAMESPACE_PARAM)),
    clusterId: text(params.get(CREATE_INSTANCE_CLUSTER_PARAM)),
  }
}

/**
 * Removes the contract-specific query parameters after a single consumption
 * while preserving the page's own query parameters and history semantics.
 * Returns true when anything was removed so callers know whether to call
 * replaceState.
 */
export function clearCreateInstanceParams(url: URL): boolean {
  // `namespace` and `clusterId` are also used as page filters, so only clear
  // the four parameters owned exclusively by this contract. When `create=1` is
  // absent, leave existing query strings untouched.
  if (url.searchParams.get(CREATE_INSTANCE_PARAM) !== '1') return false
  for (const name of [
    CREATE_INSTANCE_PARAM,
    CREATE_INSTANCE_IMAGE_REF_PARAM,
    CREATE_INSTANCE_IMAGE_TAG_PARAM,
    CREATE_INSTANCE_IMAGE_SOURCE_PARAM,
  ]) {
    url.searchParams.delete(name)
  }
  return true
}
