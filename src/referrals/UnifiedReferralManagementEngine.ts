
/**
 * BEAST System 3.0
 * Unified Human Services Referral Management Engine
 *
 * Purpose:
 * Coordinate referrals from household needs to community providers.
 * Track provider responses, follow-ups, alternate pathways, and confirmed
 * service delivery.
 *
 * IMPORTANT:
 * - This is an in-memory reference implementation.
 * - It does not determine eligibility for government benefits.
 * - It does not establish that a service was delivered merely because a
 *   referral was sent or accepted.
 * - Production deployment requires durable storage, authenticated identity,
 *   authorization enforcement, consent records, and protected audit storage.
 */

export type ReferralStatus =
  | "PENDING_PROVIDER"
  | "ACCEPTED"
  | "DECLINED"
  | "CONTACT_REQUIRED"
  | "SERVICE_SCHEDULED"
  | "SERVICE_DELIVERED"
  | "CLOSED_UNRESOLVED"
  | "CANCELLED";

export type ReferralPriority = "LOW" | "NORMAL" | "HIGH" | "URGENT";

export interface ReferralNeed {
  needId: string;
  householdCaseId: string;
  domain: string;
  description: string;
  priority: ReferralPriority;
  serviceArea?: string;
}

export interface ReferralProvider {
  providerId: string;
  name: string;
  serviceCategories: string[];
  serviceAreas: string[];
  active: boolean;
  verified: boolean;
  acceptingReferrals: boolean;
}

export interface ReferralProviderDirectory {
  findProviders(
    need: ReferralNeed
  ): Promise<ReferralProvider[]>;
}

export interface ReferralConsentPort {
  hasValidConsent(
    householdCaseId: string,
    providerId: string,
    purpose: "REFERRAL"
  ): Promise<boolean>;
}

export interface ReferralAuthorizationPort {
  can(
    actorId: string,
    action:
      | "CREATE_REFERRAL"
      | "UPDATE_REFERRAL"
      | "CONFIRM_DELIVERY"
      | "CLOSE_REFERRAL"
  ): Promise<boolean>;
}

export interface ReferralDependencies {
  directory: ReferralProviderDirectory;
  consent: ReferralConsentPort;
  authorization: ReferralAuthorizationPort;
  clock?: () => Date;
  createId?: () => string;
  defaultFollowUpDays?: number;
}

export interface ReferralRecord {
  referralId: string;
  householdCaseId: string;
  needId: string;
  providerId: string;
  providerName: string;
  domain: string;
  priority: ReferralPriority;
  status: ReferralStatus;
  attemptNumber: number;
  createdAt: string;
  updatedAt: string;
  followUpDueAt: string;
  acceptedAt?: string;
  scheduledAt?: string;
  deliveredAt?: string;
  closedAt?: string;
  declineReason?: string;
  unresolvedReason?: string;
  deliveryEvidenceReference?: string;
  lastUpdatedBy: string;
}

export interface ReferralEvent {
  eventId: string;
  referralId: string;
  eventType:
    | "REFERRAL_CREATED"
    | "PROVIDER_ACCEPTED"
    | "PROVIDER_DECLINED"
    | "CONTACT_REQUESTED"
    | "SERVICE_SCHEDULED"
    | "FOLLOW_UP_RECORDED"
    | "ALTERNATE_PROVIDER_CREATED"
    | "SERVICE_DELIVERY_CONFIRMED"
    | "REFERRAL_CLOSED"
    | "REFERRAL_CANCELLED";
  actorId: string;
  occurredAt: string;
  previousStatus?: ReferralStatus;
  newStatus?: ReferralStatus;
  note?: string;
}

export interface CreateReferralRequest {
  need: ReferralNeed;
  providerId: string;
  actorId: string;
}

export interface ReferralFollowUpRequest {
  referralId: string;
  actorId: string;
  nextFollowUpAt?: string;
  note?: string;
}

export interface ReferralDeliveryRequest {
  referralId: string;
  actorId: string;
  evidenceReference: string;
}

export interface ReferralSummary {
  total: number;
  pending: number;
  accepted: number;
  declined: number;
  awaitingContact: number;
  scheduled: number;
  delivered: number;
  unresolved: number;
  cancelled: number;
}

export class ReferralManagementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReferralManagementError";
  }
}

export class UnifiedReferralManagementEngine {
  private readonly referrals = new Map<string, ReferralRecord>();
  private readonly events: ReferralEvent[] = [];

  private readonly clock: () => Date;
  private readonly createId: () => string;
  private readonly followUpDays: number;

  constructor(private readonly dependencies: ReferralDependencies) {
    this.clock = dependencies.clock ?? (() => new Date());
    this.createId =
      dependencies.createId ??
      (() => crypto.randomUUID());

    this.followUpDays = dependencies.defaultFollowUpDays ?? 3;

    if (!Number.isInteger(this.followUpDays) || this.followUpDays < 1) {
      throw new ReferralManagementError(
        "Default follow-up days must be a positive integer."
      );
    }
  }

  /**
   * Creates a referral only when:
   * 1. The actor is authorized.
   * 2. The selected provider is active, verified, and accepting referrals.
   * 3. The provider offers the requested domain and service area.
   * 4. Valid referral consent exists for this household and provider.
   */
  async createReferral(
    request: CreateReferralRequest
  ): Promise<ReferralRecord> {
    this.validateActor(request.actorId);
    this.validateNeed(request.need);

    await this.requirePermission(
      request.actorId,
      "CREATE_REFERRAL"
    );

    const providers = await this.dependencies.directory.findProviders(
      request.need
    );

    const provider = providers.find(
      (candidate) => candidate.providerId === request.providerId
    );

    if (!provider) {
      throw new ReferralManagementError(
        "The selected provider was not returned by the provider directory."
      );
    }

    this.validateProvider(provider, request.need);

    const consentValid =
      await this.dependencies.consent.hasValidConsent(
        request.need.householdCaseId,
        provider.providerId,
        "REFERRAL"
      );

    if (!consentValid) {
      throw new ReferralManagementError(
        "Valid household consent is required before creating this referral."
      );
    }

    const now = this.clock();
    const referralId = this.createId();

    if (this.referrals.has(referralId)) {
      throw new ReferralManagementError(
        "The referral identifier already exists."
      );
    }

    const referral: ReferralRecord = {
      referralId,
      householdCaseId: request.need.householdCaseId,
      needId: request.need.needId,
      providerId: provider.providerId,
      providerName: provider.name,
      domain: request.need.domain,
      priority: request.need.priority,
      status: "PENDING_PROVIDER",
      attemptNumber: 1,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      followUpDueAt: this.addDays(now, this.followUpDays),
      lastUpdatedBy: request.actorId
    };

    this.referrals.set(referralId, referral);

    this.recordEvent({
      referralId,
      eventType: "REFERRAL_CREATED",
      actorId: request.actorId,
      newStatus: "PENDING_PROVIDER"
    });

    return this.copyReferral(referral);
  }

  /**
   * Records a provider's acceptance of a pending referral.
   */
  async acceptReferral(
    referralId: string,
    actorId: string
  ): Promise<ReferralRecord> {
    await this.requirePermission(actorId, "UPDATE_REFERRAL");

    const referral = this.requireReferral(referralId);
    this.requireStatus(referral, ["PENDING_PROVIDER"]);

    return this.transition(
      referral,
      "ACCEPTED",
      actorId,
      "PROVIDER_ACCEPTED",
      { acceptedAt: this.clock().toISOString() }
    );
  }

  /**
   * Records a provider decline. The referral remains available for
   * alternate-provider matching.
   */
  async declineReferral(
    referralId: string,
    actorId: string,
    reason: string
  ): Promise<ReferralRecord> {
    await this.requirePermission(actorId, "UPDATE_REFERRAL");

    const referral = this.requireReferral(referralId);
    this.requireStatus(referral, ["PENDING_PROVIDER", "ACCEPTED"]);

    const safeReason = this.validateShortText(reason, "Decline reason");

    return this.transition(
      referral,
      "DECLINED",
      actorId,
      "PROVIDER_DECLINED",
      { declineReason: safeReason }
    );
  }

  /**
   * Indicates that the household or case worker must make contact.
   * This is not a confirmation that contact has occurred.
   */
  async requestContact(
    referralId: string,
    actorId: string
  ): Promise<ReferralRecord> {
    await this.requirePermission(actorId, "UPDATE_REFERRAL");

    const referral = this.requireReferral(referralId);
    this.requireStatus(referral, ["PENDING_PROVIDER", "ACCEPTED"]);

    return this.transition(
      referral,
      "CONTACT_REQUIRED",
      actorId,
      "CONTACT_REQUESTED"
    );
  }

  /**
   * Records a scheduled service appointment.
   * Scheduling is not the same as service delivery.
   */
  async scheduleService(
    referralId: string,
    actorId: string,
    scheduledAt: string
  ): Promise<ReferralRecord> {
    await this.requirePermission(actorId, "UPDATE_REFERRAL");

    const referral = this.requireReferral(referralId);
    this.requireStatus(referral, ["ACCEPTED", "CONTACT_REQUIRED"]);

    const date = new Date(scheduledAt);

    if (Number.isNaN(date.getTime())) {
      throw new ReferralManagementError(
        "A valid service appointment date is required."
      );
    }

    return this.transition(
      referral,
      "SERVICE_SCHEDULED",
      actorId,
      "SERVICE_SCHEDULED",
      { scheduledAt: date.toISOString() }
    );
  }

  /**
   * Records a follow-up and optionally schedules the next follow-up.
   * A follow-up does not automatically change the referral outcome.
   */
  async recordFollowUp(
    request: ReferralFollowUpRequest
  ): Promise<ReferralRecord> {
    await this.requirePermission(request.actorId, "UPDATE_REFERRAL");

    const referral = this.requireReferral(request.referralId);

    this.requireStatus(referral, [
      "PENDING_PROVIDER",
      "ACCEPTED",
      "DECLINED",
      "CONTACT_REQUIRED",
      "SERVICE_SCHEDULED"
    ]);

    const nextDate = request.nextFollowUpAt
      ? new Date(request.nextFollowUpAt)
      : new Date(this.addDays(this.clock(), this.followUpDays));

    if (Number.isNaN(nextDate.getTime())) {
      throw new ReferralManagementError(
        "The next follow-up date is invalid."
      );
    }

    const updated: ReferralRecord = {
      ...referral,
      followUpDueAt: nextDate.toISOString(),
      updatedAt: this.clock().toISOString(),
      lastUpdatedBy: request.actorId
    };

    this.referrals.set(referral.referralId, updated);

    this.recordEvent({
      referralId: referral.referralId,
      eventType: "FOLLOW_UP_RECORDED",
      actorId: request.actorId,
      note: request.note
        ? this.validateShortText(request.note, "Follow-up note")
        : undefined
    });

    return this.copyReferral(updated);
  }

  /**
   * Creates a new referral attempt with another eligible provider.
   * The original referral remains in the history.
   */
  async createAlternateReferral(
    originalReferralId: string,
    alternateProviderId: string,
    actorId: string
  ): Promise<ReferralRecord> {
    await this.requirePermission(actorId, "CREATE_REFERRAL");

    const original = this.requireReferral(originalReferralId);

    this.requireStatus(original, ["DECLINED", "CLOSED_UNRESOLVED"]);

    const providers = await this.dependencies.directory.findProviders({
      needId: original.needId,
      householdCaseId: original.householdCaseId,
      domain: original.domain,
      description: "Alternate provider referral",
      priority: original.priority
    });

    const provider = providers.find(
      (candidate) => candidate.providerId === alternateProviderId
    );

    if (!provider) {
      throw new ReferralManagementError(
        "The alternate provider is not eligible for this referral."
      );
    }

    this.validateProvider(provider, {
      needId: original.needId,
      householdCaseId: original.householdCaseId,
      domain: original.domain,
      description: "Alternate provider referral",
      priority: original.priority
    });

    const consentValid =
      await this.dependencies.consent.hasValidConsent(
        original.householdCaseId,
        provider.providerId,
        "REFERRAL"
      );

    if (!consentValid) {
      throw new ReferralManagementError(
        "Valid consent for the alternate provider is required."
      );
    }

    const alternate = await this.createReferral({
      need: {
        needId: original.needId,
        householdCaseId: original.householdCaseId,
        domain: original.domain,
        description: "Alternate provider referral",
        priority: original.priority
      },
      providerId: alternateProviderId,
      actorId
    });

    const updated: ReferralRecord = {
      ...alternate,
      attemptNumber: original.attemptNumber + 1
    };

    this.referrals.set(updated.referralId, updated);

    this.recordEvent({
      referralId: updated.referralId,
      eventType: "ALTERNATE_PROVIDER_CREATED",
      actorId,
      note: `Alternate attempt ${updated.attemptNumber}`
    });

    return this.copyReferral(updated);
  }

  /**
   * Confirms service delivery.
   *
   * The evidence reference should point to a protected record in the
   * production evidence system. Do not place medical details, financial
   * information, or other sensitive household data in this reference.
   */
  async confirmServiceDelivery(
    request: ReferralDeliveryRequest
  ): Promise<ReferralRecord> {
    await this.requirePermission(
      request.actorId,
      "CONFIRM_DELIVERY"
    );

    const referral = this.requireReferral(request.referralId);
    this.requireStatus(referral, ["ACCEPTED", "SERVICE_SCHEDULED"]);

    const evidenceReference = this.validateShortText(
      request.evidenceReference,
      "Delivery evidence reference"
    );

    return this.transition(
      referral,
      "SERVICE_DELIVERED",
      request.actorId,
      "SERVICE_DELIVERY_CONFIRMED",
      {
        deliveredAt: this.clock().toISOString(),
        deliveryEvidenceReference: evidenceReference
      }
    );
  }

  /**
   * Closes an unsuccessful referral without representing the need
   * as resolved. A separate case-management workflow should continue
   * looking for another service pathway.
   */
  async closeUnresolved(
    referralId: string,
    actorId: string,
    reason: string
  ): Promise<ReferralRecord> {
    await this.requirePermission(actorId, "CLOSE_REFERRAL");

    const referral = this.requireReferral(referralId);

    this.requireStatus(referral, [
      "PENDING_PROVIDER",
      "ACCEPTED",
      "DECLINED",
      "CONTACT_REQUIRED",
      "SERVICE_SCHEDULED"
    ]);

    return this.transition(
      referral,
      "CLOSED_UNRESOLVED",
      actorId,
      "REFERRAL_CLOSED",
      {
        unresolvedReason: this.validateShortText(
          reason,
          "Unresolved reason"
        ),
        closedAt: this.clock().toISOString()
      }
    );
  }

  async cancelReferral(
    referralId: string,
    actorId: string,
    reason: string
  ): Promise<ReferralRecord> {
    await this.requirePermission(actorId, "CLOSE_REFERRAL");

    const referral = this.requireReferral(referralId);

    this.requireStatus(referral, [
      "PENDING_PROVIDER",
      "ACCEPTED",
      "DECLINED",
      "CONTACT_REQUIRED",
      "SERVICE_SCHEDULED"
    ]);

    return this.transition(
      referral,
      "CANCELLED",
      actorId,
      "REFERRAL_CANCELLED",
      {
        unresolvedReason: this.validateShortText(reason, "Cancellation reason"),
        closedAt: this.clock().toISOString()
      }
    );
  }

  getReferral(referralId: string): ReferralRecord {
    return this.copyReferral(this.requireReferral(referralId));
  }

  getHouseholdReferrals(householdCaseId: string): ReferralRecord[] {
    return Array.from(this.referrals.values())
      .filter((item) => item.householdCaseId === householdCaseId)
      .map((item) => this.copyReferral(item));
  }

  getOverdueFollowUps(asOf: Date = this.clock()): ReferralRecord[] {
    const timestamp = asOf.getTime();

    return Array.from(this.referrals.values())
      .filter((item) => {
        const active = ![
          "SERVICE_DELIVERED",
          "CLOSED_UNRESOLVED",
          "CANCELLED"
        ].includes(item.status);

        return active && new Date(item.followUpDueAt).getTime() <= timestamp;
      })
      .map((item) => this.copyReferral(item));
  }

  getSummary(householdCaseId?: string): ReferralSummary {
    const records = Array.from(this.referrals.values()).filter(
      (item) =>
        householdCaseId === undefined ||
        item.householdCaseId === householdCaseId
    );

    return {
      total: records.length,
      pending: records.filter(
        (item) => item.status === "PENDING_PROVIDER"
      ).length,
      accepted: records.filter(
        (item) => item.status === "ACCEPTED"
      ).length,
      declined: records.filter(
        (item) => item.status === "DECLINED"
      ).length,
      awaitingContact: records.filter(
        (item) => item.status === "CONTACT_REQUIRED"
      ).length,
      scheduled: records.filter(
        (item) => item.status === "SERVICE_SCHEDULED"
      ).length,
      delivered: records.filter(
        (item) => item.status === "SERVICE_DELIVERED"
      ).length,
      unresolved: records.filter(
        (item) => item.status === "CLOSED_UNRESOLVED"
      ).length,
      cancelled: records.filter(
        (item) => item.status === "CANCELLED"
      ).length
    };
  }

  getEventHistory(referralId: string): ReferralEvent[] {
    this.requireReferral(referralId);

    return this.events
      .filter((event) => event.referralId === referralId)
      .map((event) => ({ ...event }));
  }

  private async transition(
    referral: ReferralRecord,
    newStatus: ReferralStatus,
    actorId: string,
    eventType: ReferralEvent["eventType"],
    fields: Partial<ReferralRecord> = {}
  ): Promise<ReferralRecord> {
    const previousStatus = referral.status;

    const updated: ReferralRecord = {
      ...referral,
      ...fields,
      status: newStatus,
      updatedAt: this.clock().toISOString(),
      lastUpdatedBy: actorId
    };

    this.referrals.set(referral.referralId, updated);

    this.recordEvent({
      referralId: referral.referralId,
      eventType,
      actorId,
      previousStatus,
      newStatus
    });

    return this.copyReferral(updated);
  }

  private recordEvent(
    event: Omit<ReferralEvent, "eventId" | "occurredAt">
  ): void {
    this.events.push({
      ...event,
      eventId: this.createId(),
      occurredAt: this.clock().toISOString()
    });
  }

  private validateProvider(
    provider: ReferralProvider,
    need: ReferralNeed
  ): void {
    if (!provider.active || !provider.verified) {
      throw new ReferralManagementError(
        "The provider must be active and verified."
      );
    }

    if (!provider.acceptingReferrals) {
      throw new ReferralManagementError(
        "The provider is not currently accepting referrals."
      );
    }

    if (!provider.serviceCategories.includes(need.domain)) {
      throw new ReferralManagementError(
        "The provider does not list the requested service domain."
      );
    }

    if (
      need.serviceArea &&
      !provider.serviceAreas.includes(need.serviceArea)
    ) {
      throw new ReferralManagementError(
        "The provider does not serve the requested service area."
      );
    }
  }

  private validateNeed(need: ReferralNeed): void {
    this.validateShortText(need.needId, "Need identifier");
    this.validateShortText(
      need.householdCaseId,
      "Household case identifier"
    );
    this.validateShortText(need.domain, "Service domain");
    this.validateShortText(need.description, "Need description");

    if (!["LOW", "NORMAL", "HIGH", "URGENT"].includes(need.priority)) {
      throw new ReferralManagementError("Invalid referral priority.");
    }
  }

  private validateActor(actorId: string): void {
    this.validateShortText(actorId, "Actor identifier");
  }

  private async requirePermission(
    actorId: string,
    action:
      | "CREATE_REFERRAL"
      | "UPDATE_REFERRAL"
      | "CONFIRM_DELIVERY"
      | "CLOSE_REFERRAL"
  ): Promise<void> {
    this.validateActor(actorId);

    const allowed = await this.dependencies.authorization.can(
      actorId,
      action
    );

    if (!allowed) {
      throw new ReferralManagementError(
        `Actor is not authorized to perform ${action}.`
      );
    }
  }

  private requireReferral(referralId: string): ReferralRecord {
    const referral = this.referrals.get(referralId);

    if (!referral) {
      throw new ReferralManagementError("Referral not found.");
    }

    return referral;
  }

  private requireStatus(
    referral: ReferralRecord,
    allowed: ReferralStatus[]
  ): void {
    if (!allowed.includes(referral.status)) {
      throw new ReferralManagementError(
        `Invalid status transition from ${referral.status}.`
      );
    }
  }

  private validateShortText(value: string, field: string): string {
    const cleaned = value?.trim();

    if (!cleaned || cleaned.length > 500) {
      throw new ReferralManagementError(
        `${field} must contain between 1 and 500 characters.`
      );
    }

    return cleaned;
  }

  private addDays(date: Date, days: number): string {
    const result = new Date(date);
    result.setUTCDate(result.getUTCDate() + days);
    return result.toISOString();
  }

  private copyReferral(referral: ReferralRecord): ReferralRecord {
    return { ...referral };
  }
}
