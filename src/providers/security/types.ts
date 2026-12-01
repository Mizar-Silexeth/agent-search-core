export interface SecurityProviderOptions {
  /** CISA KEV JSON catalog URL. */
  readonly kevUrl?: string
  /** NVD CVE API 2.0 endpoint. */
  readonly nvdUrl?: string
  /** Per-request network timeout in milliseconds. */
  readonly timeoutMs?: number
  /** Maximum decoded response body size in bytes. */
  readonly maxResponseBytes?: number
  /** Optional NVD API key. */
  readonly nvdApiKey?: string
}

export interface ResolvedSecurityOptions {
  readonly kevUrl: string
  readonly nvdUrl: string
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly nvdApiKey: string | undefined
}

export interface NormalizedSeverity {
  readonly label: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE'
  readonly score: number
  readonly version: string
  readonly vector: string | undefined
  readonly source: string | undefined
  readonly type: string | undefined
}

export interface NormalizedReference {
  readonly url: string
  readonly source: string | undefined
  readonly tags: readonly string[]
}

export interface NormalizedAdvisory {
  readonly cveId: string
  readonly title: string | undefined
  readonly vendor: string | undefined
  readonly product: string | undefined
  readonly vendors: readonly string[]
  readonly products: readonly string[]
  readonly description: string | undefined
  readonly kevDescription: string | undefined
  readonly nvdDescription: string | undefined
  readonly publishedAt: string | undefined
  readonly lastModifiedAt: string | undefined
  readonly dateAdded: string | undefined
  readonly dueDate: string | undefined
  readonly requiredAction: string | undefined
  readonly knownExploited: boolean
  readonly knownRansomwareCampaignUse: string | undefined
  readonly forensicTriage: string | undefined
  readonly notes: string | undefined
  readonly cwes: readonly string[]
  readonly weaknesses: readonly string[]
  readonly severity: NormalizedSeverity | undefined
  readonly references: readonly NormalizedReference[]
  readonly vulnStatus: string | undefined
  readonly sources: readonly string[]
}

export interface ParsedSecurityQuery {
  readonly raw: string
  readonly exactCve: string | undefined
  readonly cve: string | undefined
  readonly vendor: string | undefined
  readonly product: string | undefined
  readonly terms: readonly string[]
}