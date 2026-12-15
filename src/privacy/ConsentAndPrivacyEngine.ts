
/**
 * BEAST Hoosier Integrated Human Services Network
 * File: src/privacy/ConsentAndPrivacyEngine.ts
 *
 * Purpose:
 * Maintain purpose-specific consent records and evaluate whether a
 * proposed information disclosure is permitted.
 *
 * Important:
 * - Default deny.
 * - Consent is specific to one subject, recipient, purpose, and data category.
 * - Withdrawal blocks future disclosures through this engine.
 * - Consent does not establish legal authority or regulatory compliance.
 * - This reference implementation uses in-memory storage.
 */

export type ConsentPurpose =
  | "CASE_COORDINATION"
  | "PROVIDER_REFERRAL"
  | "BENEFITS_NAVIGATION"
  | "HOUSING_SUPPORT"
  | "HEALTHCARE_NAVIGATION"
  | "FOOD_ASSISTANCE"
  | "FAMILY_SUPPORT"
  | "EMPLOYMENT_SUPPORT"
  | "EMERGENCY_ASSISTANCE";

export type DataCategory =
  | "CONTACT_INFORMATION"
  | "HOUSEHOLD_COMPOSITION"
  | "SERVICE_NEEDS"
  | "BENEFITS_APPLICATION_STATUS"
  | "HOUSING_INFORMATION"
  | "FOOD_ASSISTANCE_INFORMATION"
  | "EMPLOYMENT_INFORMATION"
  | "HEALTHCARE_NAVIGATION_INFORMATION"
  | "REFERRAL_STATUS"
  | "CASE_PROGRESS";

export type ConsentStatus =
  | "ACTIVE"
  | "DENIED"
  | "WITHDRAWN"
  | "EXPIRED";

export type ConsentActorRelationship =
  | "SELF"
  | "PARENT_OR_GUARDIAN"
  | "AUTHORIZED_REPRESENTATIVE"
  | "OTHER_LEGALLY_AUTHORIZED_PERSON";

export type ConsentAction =
  | "GRANT_CONSENT"
  | "RECORD_DENIAL"
  | "WITHDRAW_CONSENT"
  | "VIEW_CONSENT"
  | "EVALUATE_DISCLOSURE";

export interface ConsentAuthorizationPort {
  /**
   * Must consult a trusted authorization system.
   * Do not implement this using a caller-supplied boolean.
   */
  canPerform(
    actorId: string,
    action: ConsentAction,
    subjectId: string
  ): boolean;
}

export interface ConsentClock {
  now(): Date;
}

export interface ConsentIdGenerator {
  nextId(): string;
}

export interface ConsentRecord {
  id: string;
  subjectId: string;
  consentingPartyId: string;
  relationship: ConsentActorRelationship;

  /**
   * Required when someone other than the subject grants consent.
   * Store a reference to verified authority evidence, not the evidence itself.
   */
  authorityReference?: string;

  recipientOrganizationId: string;
  purpose: ConsentPurpose;
  dataCategory: DataCategory;

  status: ConsentStatus;
  noticeVersion: string;

  grantedAt?: string;
  expiresAt?: string;
  withdrawnAt?: string;

  createdAt: string;
  updatedAt: string;
}

export interface GrantConsentRequest {
  actorId: string;
  subjectId: string;
  consentingPartyId: string;
  relationship: ConsentActorRelationship;
  authorityReference?: string;

  recipientOrganizationId: string;
  purpose: ConsentPurpose;
  dataCategory: DataCategory;

  noticeVersion: string;
  expiresAt: string;
}

export interface DenyConsentRequest {
  actorId: string;
  subjectId: string;
  consentingPartyId: string;
  relationship: ConsentActorRelationship;
  authorityReference?: string;

  recipientOrganizationId: string;
  purpose: ConsentPurpose;
  dataCategory: DataCategory;

  noticeVersion: string;
  expiresAt: string;
}

export interface WithdrawConsentRequest {
  actorId: string;
  consentId: string;
  reasonCode: string;
}

export interface DisclosureRequest {
  actorId: string;
  subjectId: string;
  recipientOrganizationId: string;
  purpose: ConsentPurpose;
  dataCategory: DataCategory;
}

export interface DisclosureDecision {
  permitted: boolean;
  reason:
    | "CONSENT_FOUND"
    | "CONSENT_NOT_FOUND"
    | "CONSENT_DENIED"
    | "CONSENT_WITHDRAWN"
    | "CONSENT_EXPIRED"
    | "AUTHORIZATION_FAILED";

  consentId?: string;
  evaluatedAt: string;
}

export interface ConsentEvent {
  id: string;
  consentId: string;
  subjectId: string;
  actorId: string;

  eventType:
    | "CONSENT_GRANTED"
    | "CONSENT_DENIED"
    | "CONSENT_WITHDRAWN";

  reasonCode?: string;
  occurredAt: string;
}

export interface ConsentEngineDependencies {
  authorization: ConsentAuthorizationPort;
  clock?: ConsentClock;
  ids: ConsentIdGenerator;
}

export interface ConsentSummary {
  total: number;
  active: number;
  denied: number;
  withdrawn: number;
  expired: number;
}

export class ConsentPrivacyError extends Error {
  constructor(
    message: string,
    public readonly code: string
  ) {
    super(message);
    this.name = "ConsentPrivacyError";
  }
}

export class ConsentAndPrivacyEngine {
  private readonly records = new Map<string, ConsentRecord>();
  private readonly events: ConsentEvent[] = [];

  private readonly authorization: ConsentAuthorizationPort;
  private readonly clock: ConsentClock;
  private readonly ids: ConsentIdGenerator;

  constructor(dependencies: ConsentEngineDependencies) {
    this.authorization = dependencies.authorization;
    this.ids = dependencies.ids;

    this.clock = dependencies.clock ?? {
      now: () => new Date()
    };
  }

  /**
   * Grant consent for one specific recipient, purpose, and data category.
   * Separate records are required for separate scopes.
   */
  grantConsent(request: GrantConsentRequest): ConsentRecord {
    this.validateCommonFields(request);

    this.assertAuthorized(
      request.actorId,
      "GRANT_CONSENT",
      request.subjectId
    );

    this.validateConsentingParty(
      request.subjectId,
      request.consentingPartyId,
      request.relationship,
      request.authorityReference
    );

    const now = this.clock.now();
    const expiresAt = this.parseFutureDate(request.expiresAt);

    const record: ConsentRecord = {
      id: this.ids.nextId(),
      subjectId: request.subjectId,
      consentingPartyId: request.consentingPartyId,
      relationship: request.relationship,
      authorityReference: request.authorityReference,

      recipientOrganizationId: request.recipientOrganizationId,
      purpose: request.purpose,
      dataCategory: request.dataCategory,

      status: "ACTIVE",
      noticeVersion: request.noticeVersion,

      grantedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),

      createdAt: now.toISOString(),
      updatedAt: now.toISOString()
    };

    this.records.set(record.id, record);

    this.addEvent({
      consentId: record.id,
      subjectId: record.subjectId,
      actorId: request.actorId,
      eventType: "CONSENT_GRANTED"
    });

    return this.copyRecord(record);
  }

  /**
   * Record an explicit refusal.
   * A refusal is not treated as an active consent grant.
   */
  recordDenial(request: DenyConsentRequest): ConsentRecord {
    this.validateCommonFields(request);

    this.assertAuthorized(
      request.actorId,
      "RECORD_DENIAL",
      request.subjectId
    );

    this.validateConsentingParty(
      request.subjectId,
      request.consentingPartyId,
      request.relationship,
      request.authorityReference
    );

    const now = this.clock.now();
    const expiresAt = this.parseFutureDate(request.expiresAt);

    const record: ConsentRecord = {
      id: this.ids.nextId(),
      subjectId: request.subjectId,
      consentingPartyId: request.consentingPartyId,
      relationship: request.relationship,
      authorityReference: request.authorityReference,

      recipientOrganizationId: request.recipientOrganizationId,
      purpose: request.purpose,
      dataCategory: request.dataCategory,

      status: "DENIED",
      noticeVersion: request.noticeVersion,

      expiresAt: expiresAt.toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString()
    };

    this.records.set(record.id, record);

    this.addEvent({
      consentId: record.id,
      subjectId: record.subjectId,
      actorId: request.actorId,
      eventType: "CONSENT_DENIED"
    });

    return this.copyRecord(record);
  }

  /**
   * Withdraw an existing consent grant.
   * Withdrawal prevents future positive consent decisions.
   */
  withdrawConsent(
    request: WithdrawConsentRequest
  ): ConsentRecord {
    this.requireText(request.actorId, "actorId");
    this.requireText(request.consentId, "consentId");
    this.requireText(request.reasonCode, "reasonCode");

    const record = this.records.get(request.consentId);

    if (!record) {
      throw new ConsentPrivacyError(
        "Consent record was not found.",
        "CONSENT_NOT_FOUND"
      );
    }

    this.assertAuthorized(
      request.actorId,
      "WITHDRAW_CONSENT",
      record.subjectId
    );

    if (record.status !== "ACTIVE") {
      throw new ConsentPrivacyError(
        "Only active consent can be withdrawn.",
        "CONSENT_NOT_ACTIVE"
      );
    }

    const now = this.clock.now();

    record.status = "WITHDRAWN";
    record.withdrawnAt = now.toISOString();
    record.updatedAt = now.toISOString();

    this.records.set(record.id, record);

    this.addEvent({
      consentId: record.id,
      subjectId: record.subjectId,
      actorId: request.actorId,
      eventType: "CONSENT_WITHDRAWN",
      reasonCode: request.reasonCode
    });

    return this.copyRecord(record);
  }

  /**
   * Evaluate a proposed disclosure.
   *
   * A positive result means this engine found a matching active consent.
   * It does not mean every other legal, contractual, or security requirement
   * has been satisfied.
   */
  evaluateDisclosure(
    request: DisclosureRequest
  ): DisclosureDecision {
    this.requireText(request.actorId, "actorId");
    this.requireText(request.subjectId, "subjectId");
    this.requireText(
      request.recipientOrganizationId,
      "recipientOrganizationId"
    );

    const evaluatedAt = this.clock.now();

    if (
      !this.authorization.canPerform(
        request.actorId,
        "EVALUATE_DISCLOSURE",
        request.subjectId
      )
    ) {
      return {
        permitted: false,
        reason: "AUTHORIZATION_FAILED",
        evaluatedAt: evaluatedAt.toISOString()
      };
    }

    const matching = [...this.records.values()].filter(
      record =>
        record.subjectId === request.subjectId &&
        record.recipientOrganizationId ===
          request.recipientOrganizationId &&
        record.purpose === request.purpose &&
        record.dataCategory === request.dataCategory
    );

    if (matching.length === 0) {
      return {
        permitted: false,
        reason: "CONSENT_NOT_FOUND",
        evaluatedAt: evaluatedAt.toISOString()
      };
    }

    // A matching refusal or withdrawal blocks disclosure.
    const blockingRecord = matching
      .filter(record =>
        record.status === "DENIED" ||
        record.status === "WITHDRAWN"
      )
      .sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt)
      )[0];

    if (blockingRecord) {
      return {
        permitted: false,
        reason:
          blockingRecord.status === "DENIED"
            ? "CONSENT_DENIED"
            : "CONSENT_WITHDRAWN",
        consentId: blockingRecord.id,
        evaluatedAt: evaluatedAt.toISOString()
      };
    }

    const activeRecord = matching
      .filter(record => record.status === "ACTIVE")
      .sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt)
      )[0];

    if (!activeRecord) {
      return {
        permitted: false,
        reason: "CONSENT_NOT_FOUND",
        evaluatedAt: evaluatedAt.toISOString()
      };
    }

    const expiration = activeRecord.expiresAt
      ? new Date(activeRecord.expiresAt)
      : null;

    if (
      !expiration ||
      !Number.isFinite(expiration.getTime()) ||
      expiration.getTime() <= evaluatedAt.getTime()
    ) {
      activeRecord.status = "EXPIRED";
      activeRecord.updatedAt = evaluatedAt.toISOString();

      return {
        permitted: false,
        reason: "CONSENT_EXPIRED",
        consentId: activeRecord.id,
        evaluatedAt: evaluatedAt.toISOString()
      };
    }

    return {
      permitted: true,
      reason: "CONSENT_FOUND",
      consentId: activeRecord.id,
      evaluatedAt: evaluatedAt.toISOString()
    };
  }

  /**
   * Retrieve consent records only after authorization.
   */
  getConsentRecords(
    actorId: string,
    subjectId: string
  ): ConsentRecord[] {
    this.assertAuthorized(
      actorId,
      "VIEW_CONSENT",
      subjectId
    );

    this.refreshExpiredRecords(subjectId);

    return [...this.records.values()]
      .filter(record => record.subjectId === subjectId)
      .map(record => this.copyRecord(record));
  }

  /**
   * Return consent event metadata.
   * Events intentionally exclude sensitive service or personal payloads.
   */
  getConsentEvents(
    actorId: string,
    subjectId: string
  ): ConsentEvent[] {
    this.assertAuthorized(
      actorId,
      "VIEW_CONSENT",
      subjectId
    );

    return this.events
      .filter(event => event.subjectId === subjectId)
      .map(event => ({ ...event }));
  }

  getSummary(
    actorId: string,
    subjectId: string
  ): ConsentSummary {
    this.assertAuthorized(
      actorId,
      "VIEW_CONSENT",
      subjectId
    );

    this.refreshExpiredRecords(subjectId);

    const records = [...this.records.values()]
      .filter(record => record.subjectId === subjectId);

    return {
      total: records.length,
      active: records.filter(r => r.status === "ACTIVE").length,
      denied: records.filter(r => r.status === "DENIED").length,
      withdrawn: records.filter(r => r.status === "WITHDRAWN").length,
      expired: records.filter(r => r.status === "EXPIRED").length
    };
  }

  private validateCommonFields(
    request: GrantConsentRequest | DenyConsentRequest
  ): void {
    this.requireText(request.actorId, "actorId");
    this.requireText(request.subjectId, "subjectId");
    this.requireText(
      request.consentingPartyId,
      "consentingPartyId"
    );
    this.requireText(
      request.recipientOrganizationId,
      "recipientOrganizationId"
    );
    this.requireText(request.noticeVersion, "noticeVersion");

    if (!request.purpose || !request.dataCategory) {
      throw new ConsentPrivacyError(
        "A purpose and data category are required.",
        "INVALID_SCOPE"
      );
    }
  }

  private validateConsentingParty(
    subjectId: string,
    consentingPartyId: string,
    relationship: ConsentActorRelationship,
    authorityReference?: string
  ): void {
    if (relationship === "SELF") {
      if (subjectId !== consentingPartyId) {
        throw new ConsentPrivacyError(
          "Self-consent requires the subject and consenting party to match.",
          "SELF_CONSENT_MISMATCH"
        );
      }

      return;
    }

    if (subjectId === consentingPartyId) {
      throw new ConsentPrivacyError(
        "A representative relationship cannot be used for self-consent.",
        "REPRESENTATIVE_RELATIONSHIP_MISMATCH"
      );
    }

    this.requireText(
      authorityReference ?? "",
      "authorityReference"
    );
  }

  private parseFutureDate(value: string): Date {
    const date = new Date(value);

    if (
      !value ||
      !Number.isFinite(date.getTime()) ||
      date.getTime() <= this.clock.now().getTime()
    ) {
      throw new ConsentPrivacyError(
        "Consent expiration must be a valid future date.",
        "INVALID_EXPIRATION"
      );
    }

    return date;
  }

  private refreshExpiredRecords(subjectId: string): void {
    const now = this.clock.now();

    for (const record of this.records.values()) {
      if (
        record.subjectId !== subjectId ||
        record.status !== "ACTIVE" ||
        !record.expiresAt
      ) {
        continue;
      }

      if (new Date(record.expiresAt).getTime() <= now.getTime()) {
        record.status = "EXPIRED";
        record.updatedAt = now.toISOString();
      }
    }
  }

  private assertAuthorized(
    actorId: string,
    action: ConsentAction,
    subjectId: string
  ): void {
    this.requireText(actorId, "actorId");
    this.requireText(subjectId, "subjectId");

    if (!this.authorization.canPerform(actorId, action, subjectId)) {
      throw new ConsentPrivacyError(
        "The actor is not authorized to perform this consent operation.",
        "AUTHORIZATION_FAILED"
      );
    }
  }

  private addEvent(
    input: Omit<
      ConsentEvent,
      "id" | "occurredAt"
    >
  ): void {
    this.events.push({
      ...input,
      id: this.ids.nextId(),
      occurredAt: this.clock.now().toISOString()
    });
  }

  private requireText(value: string, field: string): void {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new ConsentPrivacyError(
        `${field} is required.`,
        "INVALID_INPUT"
      );
    }
  }

  private copyRecord(record: ConsentRecord): ConsentRecord {
    return { ...record };
  }
}
