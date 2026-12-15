
/**
 * BEAST Hoosier Integrated Human Services Network
 * File: src/audit/HumanServicesAuditEngine.ts
 *
 * Provides structured operational audit events, integrity chaining,
 * event filtering, and verification.
 *
 * Reference implementation:
 * - In-memory storage only.
 * - Uses Web Crypto SHA-256 when available.
 * - Production requires durable append-only storage, trusted identity,
 *   external integrity anchoring, and independent security controls.
 */

export type AuditDomain =
  | "HOUSEHOLD_CASE"
  | "NEEDS_ASSESSMENT"
  | "PROVIDER_NETWORK"
  | "REFERRAL"
  | "BENEFITS_NAVIGATION"
  | "SERVICE_CONTINUITY"
  | "CONSENT_PRIVACY"
  | "SYSTEM_SECURITY"
  | "NETWORK_CONFIGURATION";

export type AuditOutcome =
  | "SUCCESS"
  | "DENIED"
  | "FAILED"
  | "REVIEW_REQUIRED";

export type AuditSeverity =
  | "INFO"
  | "NOTICE"
  | "WARNING"
  | "CRITICAL";

export interface AuditActor {
  actorId: string;
  organizationId: string;
  role?: string;
}

export interface AuditEventInput {
  domain: AuditDomain;
  action: string;

  actor: AuditActor;

  subjectId?: string;
  householdId?: string;
  resourceType: string;
  resourceId: string;

  outcome: AuditOutcome;
  severity: AuditSeverity;

  correlationId?: string;
  reasonCode?: string;

  /**
   * Metadata must contain non-sensitive operational values only.
   * Never include SSNs, passwords, tokens, clinical notes,
   * benefit documents, or unrestricted personal information.
   */
  metadata?: Record<string, string | number | boolean | null>;
}

export interface AuditEvent {
  id: string;
  sequence: number;
  timestamp: string;

  domain: AuditDomain;
  action: string;

  actor: AuditActor;

  subjectId?: string;
  householdId?: string;

  resourceType: string;
  resourceId: string;

  outcome: AuditOutcome;
  severity: AuditSeverity;

  correlationId?: string;
  reasonCode?: string;

  metadata: Record<string, string | number | boolean | null>;

  previousHash: string;
  eventHash: string;
}

export interface AuditAuthorizationPort {
  authorize(input: {
    actor: AuditActor;
    action: "APPEND_AUDIT" | "READ_AUDIT" | "VERIFY_AUDIT";
    householdId?: string;
  }): Promise<boolean>;
}

export interface AuditDependencies {
  authorization: AuditAuthorizationPort;
  now?: () => Date;
  createId?: () => string;
  hash?: (value: string) => Promise<string>;
}

export interface AuditQuery {
  householdId?: string;
  subjectId?: string;
  domain?: AuditDomain;
  actorId?: string;
  resourceId?: string;
  outcome?: AuditOutcome;
  from?: string;
  to?: string;
  limit?: number;
}

export interface AuditVerificationResult {
  valid: boolean;
  checkedEvents: number;
  brokenSequence?: number;
  reason?: string;
}

export class HumanServicesAuditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HumanServicesAuditError";
  }
}

const GENESIS_HASH = "GENESIS";

export class HumanServicesAuditEngine {
  private readonly events: AuditEvent[] = [];
  private readonly now: () => Date;
  private readonly createId: () => string;
  private readonly hashValue: (value: string) => Promise<string>;

  constructor(private readonly dependencies: AuditDependencies) {
    this.now = dependencies.now ?? (() => new Date());

    this.createId =
      dependencies.createId ??
      (() =>
        `audit_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

    this.hashValue =
      dependencies.hash ?? this.defaultHash;
  }

  /**
   * Append a new audit event.
   *
   * Events are append-only through this class.
   * A hash chain detects changes but does not independently prevent
   * a privileged operator from rewriting the entire in-memory chain.
   */
  async append(
    actor: AuditActor,
    input: AuditEventInput
  ): Promise<AuditEvent> {
    this.validateInput(actor, input);

    await this.requireAuthorization(
      actor,
      "APPEND_AUDIT",
      input.householdId
    );

    const previousEvent = this.events[this.events.length - 1];
    const previousHash = previousEvent?.eventHash ?? GENESIS_HASH;

    const sequence = this.events.length + 1;
    const timestamp = this.now().toISOString();

    const eventWithoutHash = {
      id: this.createId(),
      sequence,
      timestamp,

      domain: input.domain,
      action: input.action,

      actor: { ...actor },

      subjectId: input.subjectId,
      householdId: input.householdId,

      resourceType: input.resourceType,
      resourceId: input.resourceId,

      outcome: input.outcome,
      severity: input.severity,

      correlationId: input.correlationId,
      reasonCode: input.reasonCode,

      metadata: { ...(input.metadata ?? {}) },

      previousHash
    };

    const eventHash = await this.hashValue(
      this.canonicalize(eventWithoutHash)
    );

    const event: AuditEvent = {
      ...eventWithoutHash,
      eventHash
    };

    this.events.push(event);

    return this.copyEvent(event);
  }

  /**
   * Retrieve events according to an authorized query.
   * Results are returned newest first.
   */
  async query(
    actor: AuditActor,
    query: AuditQuery = {}
  ): Promise<AuditEvent[]> {
    await this.requireAuthorization(
      actor,
      "READ_AUDIT",
      query.householdId
    );

    this.validateQuery(query);

    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;

    const matches = this.events.filter((event) => {
      if (
        query.householdId &&
        event.householdId !== query.householdId
      ) return false;

      if (
        query.subjectId &&
        event.subjectId !== query.subjectId
      ) return false;

      if (query.domain && event.domain !== query.domain) return false;

      if (
        query.actorId &&
        event.actor.actorId !== query.actorId
      ) return false;

      if (
        query.resourceId &&
        event.resourceId !== query.resourceId
      ) return false;

      if (query.outcome && event.outcome !== query.outcome) {
        return false;
      }

      const eventTime = new Date(event.timestamp);

      if (from && eventTime < from) return false;
      if (to && eventTime > to) return false;

      return true;
    });

    const limit = query.limit ?? 100;

    return matches
      .slice(-limit)
      .reverse()
      .map((event) => this.copyEvent(event));
  }

  /**
   * Verify sequence continuity, previous-hash references,
   * and each event's content hash.
   */
  async verifyIntegrity(
    actor: AuditActor
  ): Promise<AuditVerificationResult> {
    await this.requireAuthorization(
      actor,
      "VERIFY_AUDIT"
    );

    let expectedPreviousHash = GENESIS_HASH;

    for (let index = 0; index < this.events.length; index++) {
      const event = this.events[index];

      if (event.sequence !== index + 1) {
        return {
          valid: false,
          checkedEvents: index,
          brokenSequence: event.sequence,
          reason: "SEQUENCE_MISMATCH"
        };
      }

      if (event.previousHash !== expectedPreviousHash) {
        return {
          valid: false,
          checkedEvents: index,
          brokenSequence: event.sequence,
          reason: "PREVIOUS_HASH_MISMATCH"
        };
      }

      const { eventHash, ...eventWithoutHash } = event;

      const calculatedHash = await this.hashValue(
        this.canonicalize(eventWithoutHash)
      );

      if (calculatedHash !== eventHash) {
        return {
          valid: false,
          checkedEvents: index + 1,
          brokenSequence: event.sequence,
          reason: "EVENT_HASH_MISMATCH"
        };
      }

      expectedPreviousHash = eventHash;
    }

    return {
      valid: true,
      checkedEvents: this.events.length
    };
  }

  /**
   * Returns aggregate operational counts.
   * Does not expose household-level details.
   */
  async getOperationalSummary(
    actor: AuditActor
  ): Promise<{
    totalEvents: number;
    byDomain: Partial<Record<AuditDomain, number>>;
    byOutcome: Partial<Record<AuditOutcome, number>>;
    criticalEvents: number;
  }> {
    await this.requireAuthorization(actor, "READ_AUDIT");

    const byDomain: Partial<Record<AuditDomain, number>> = {};
    const byOutcome: Partial<Record<AuditOutcome, number>> = {};

    let criticalEvents = 0;

    for (const event of this.events) {
      byDomain[event.domain] = (byDomain[event.domain] ?? 0) + 1;
      byOutcome[event.outcome] = (byOutcome[event.outcome] ?? 0) + 1;

      if (event.severity === "CRITICAL") {
        criticalEvents += 1;
      }
    }

    return {
      totalEvents: this.events.length,
      byDomain,
      byOutcome,
      criticalEvents
    };
  }

  /**
   * Export a snapshot for controlled archival or external anchoring.
   * Production exports should use a signed, access-controlled process.
   */
  async exportSnapshot(
    actor: AuditActor
  ): Promise<{
    exportedAt: string;
    eventCount: number;
    firstSequence?: number;
    lastSequence?: number;
    lastHash?: string;
    events: AuditEvent[];
  }> {
    await this.requireAuthorization(actor, "READ_AUDIT");

    const first = this.events[0];
    const last = this.events[this.events.length - 1];

    return {
      exportedAt: this.now().toISOString(),
      eventCount: this.events.length,
      firstSequence: first?.sequence,
      lastSequence: last?.sequence,
      lastHash: last?.eventHash,
      events: this.events.map((event) => this.copyEvent(event))
    };
  }

  private validateInput(
    actor: AuditActor,
    input: AuditEventInput
  ): void {
    if (!actor?.actorId || !actor.organizationId) {
      throw new HumanServicesAuditError(
        "Authenticated actor identity is required."
      );
    }

    if (
      !input?.domain ||
      !input.action?.trim() ||
      !input.resourceType?.trim() ||
      !input.resourceId?.trim()
    ) {
      throw new HumanServicesAuditError(
        "Required audit event fields are missing."
      );
    }

    if (input.metadata) {
      for (const [key, value] of Object.entries(input.metadata)) {
        if (!key.trim()) {
          throw new HumanServicesAuditError(
            "Metadata keys cannot be empty."
          );
        }

        if (
          typeof value === "string" &&
          value.length > 500
        ) {
          throw new HumanServicesAuditError(
            "Metadata values exceed the permitted length."
          );
        }
      }
    }
  }

  private validateQuery(query: AuditQuery): void {
    if (
      query.limit !== undefined &&
      (!Number.isInteger(query.limit) ||
        query.limit < 1 ||
        query.limit > 1000)
    ) {
      throw new HumanServicesAuditError(
        "Audit query limit must be between 1 and 1000."
      );
    }

    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;

    if (
      (from && Number.isNaN(from.getTime())) ||
      (to && Number.isNaN(to.getTime()))
    ) {
      throw new HumanServicesAuditError(
        "Audit query contains an invalid date."
      );
    }

    if (from && to && from > to) {
      throw new HumanServicesAuditError(
        "Audit query start date must precede end date."
      );
    }
  }

  private async requireAuthorization(
    actor: AuditActor,
    action: "APPEND_AUDIT" | "READ_AUDIT" | "VERIFY_AUDIT",
    householdId?: string
  ): Promise<void> {
    if (!actor?.actorId || !actor.organizationId) {
      throw new HumanServicesAuditError(
        "Authenticated actor is required."
      );
    }

    const allowed = await this.dependencies.authorization.authorize({
      actor,
      action,
      householdId
    });

    if (!allowed) {
      throw new HumanServicesAuditError(
        `Actor is not authorized to perform ${action}.`
      );
    }
  }

  private canonicalize(value: unknown): string {
    if (value === null || typeof value !== "object") {
      return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
      return `[${value.map((item) => this.canonicalize(item)).join(",")}]`;
    }

    const object = value as Record<string, unknown>;
    const keys = Object.keys(object).sort();

    return `{${keys
      .map(
        (key) =>
          `${JSON.stringify(key)}:${this.canonicalize(object[key])}`
      )
      .join(",")}}`;
  }

  private async defaultHash(value: string): Promise<string> {
    const cryptoProvider = globalThis.crypto;

    if (!cryptoProvider?.subtle) {
      throw new HumanServicesAuditError(
        "Secure SHA-256 hashing is unavailable. Supply a trusted hash implementation."
      );
    }

    const bytes = new TextEncoder().encode(value);
    const digest = await cryptoProvider.subtle.digest("SHA-256", bytes);

    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  private copyEvent(event: AuditEvent): AuditEvent {
    return {
      ...event,
      actor: { ...event.actor },
      metadata: { ...event.metadata }
    };
  }
}
