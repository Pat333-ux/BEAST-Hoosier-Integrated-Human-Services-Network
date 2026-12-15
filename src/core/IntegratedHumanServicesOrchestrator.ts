
/**
 * BEAST 3.0
 * Hoosier Integrated Human Services Network
 *
 * Core orchestration engine.
 *
 * Responsibilities:
 * - Unified household service intake
 * - Multi-domain needs assessment
 * - Service referral coordination
 * - Provider matching
 * - Case tracking
 * - Human review and authorization
 * - Auditable service history
 *
 * This engine does not independently determine
 * government benefit eligibility or issue benefits.
 */

export type ServiceDomain =
  | "BENEFITS"
  | "HEALTHCARE"
  | "HOUSING"
  | "FOOD_SECURITY"
  | "FAMILY_SUPPORT"
  | "EMPLOYMENT"
  | "EMERGENCY_ASSISTANCE"
  | "TRANSPORTATION"
  | "CHILDCARE";

export type CaseStatus =
  | "INTAKE"
  | "ASSESSMENT"
  | "AWAITING_REVIEW"
  | "REFERRAL_PENDING"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CLOSED";

export type Priority =
  | "CRITICAL"
  | "HIGH"
  | "NORMAL"
  | "LOW";

export interface HouseholdMember {
  memberId: string;
  relationship: string;
  dependent: boolean;
}

export interface ServiceNeed {
  needId: string;
  domain: ServiceDomain;
  description: string;
  priority: Priority;
  identifiedAt: string;
  status: "OPEN" | "REFERRED" | "RESOLVED";
}

export interface ServiceReferral {
  referralId: string;
  needId: string;
  providerId?: string;
  domain: ServiceDomain;
  status:
    | "PENDING"
    | "ACCEPTED"
    | "DECLINED"
    | "COMPLETED";
  createdAt: string;
  updatedAt: string;
}

export interface HumanReview {
  reviewId: string;
  reviewerId: string;
  action: string;
  authorizedAt: string;
}

export interface HouseholdCase {
  caseId: string;
  householdId: string;
  members: HouseholdMember[];
  needs: ServiceNeed[];
  referrals: ServiceReferral[];
  reviews: HumanReview[];
  status: CaseStatus;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface AuditEvent {
  eventId: string;
  caseId: string;
  action: string;
  actorId: string;
  timestamp: string;
  previousVersion: number;
  resultingVersion: number;
}

export interface Provider {
  providerId: string;
  name: string;
  domains: ServiceDomain[];
  serviceArea: string[];
  acceptingReferrals: boolean;
}

export interface IntakeRequest {
  householdId: string;
  members: HouseholdMember[];
  needs: Array<{
    domain: ServiceDomain;
    description: string;
    priority: Priority;
  }>;
  submittedBy: string;
}

export interface OrchestratorDependencies {
  createId(): string;
  now(): string;
}

export class IntegratedHumanServicesOrchestrator {
  private cases = new Map<string, HouseholdCase>();
  private providers = new Map<string, Provider>();
  private audit: AuditEvent[] = [];

  constructor(
    private readonly dependencies: OrchestratorDependencies
  ) {}

  /**
   * Register a service provider.
   */
  registerProvider(provider: Provider): void {
    if (!provider.providerId || !provider.name) {
      throw new Error("Valid provider identity required.");
    }

    this.providers.set(provider.providerId, {
      ...provider,
      domains: [...provider.domains],
      serviceArea: [...provider.serviceArea],
    });
  }

  /**
   * Create a unified household intake.
   */
  createHouseholdCase(
    request: IntakeRequest
  ): HouseholdCase {
    if (!request.householdId || !request.submittedBy) {
      throw new Error("Household and submitting actor required.");
    }

    if (!request.needs.length) {
      throw new Error("At least one identified service need required.");
    }

    const now = this.dependencies.now();

    const serviceNeeds: ServiceNeed[] =
      request.needs.map((need) => ({
        needId: this.dependencies.createId(),
        domain: need.domain,
        description: need.description,
        priority: need.priority,
        identifiedAt: now,
        status: "OPEN",
      }));

    const householdCase: HouseholdCase = {
      caseId: this.dependencies.createId(),
      householdId: request.householdId,
      members: request.members.map(member => ({ ...member })),
      needs: serviceNeeds,
      referrals: [],
      reviews: [],
      status: "INTAKE",
      createdAt: now,
      updatedAt: now,
      version: 1,
    };

    this.cases.set(
      householdCase.caseId,
      householdCase
    );

    this.recordAudit(
      householdCase,
      "HOUSEHOLD_CASE_CREATED",
      request.submittedBy,
      0
    );

    return this.getCase(householdCase.caseId);
  }

  /**
   * Find providers capable of addressing
   * an identified household need.
   */
  matchProviders(
    needId: string,
    serviceArea: string
  ): Provider[] {
    const need = this.findNeed(needId);

    if (!need) {
      throw new Error("Service need not found.");
    }

    return [...this.providers.values()]
      .filter(provider =>
        provider.acceptingReferrals &&
        provider.domains.includes(need.domain) &&
        provider.serviceArea.includes(serviceArea)
      )
      .map(provider => ({
        ...provider,
        domains: [...provider.domains],
        serviceArea: [...provider.serviceArea],
      }));
  }

  /**
   * Create a service referral.
   * Actual provider acceptance must be confirmed.
   */
  createReferral(
    caseId: string,
    needId: string,
    actorId: string,
    providerId?: string
  ): ServiceReferral {
    const householdCase = this.requireCase(caseId);

    const need = householdCase.needs.find(
      item => item.needId === needId
    );

    if (!need || need.status !== "OPEN") {
      throw new Error("Open service need not found.");
    }

    if (providerId) {
      const provider = this.providers.get(providerId);

      if (
        !provider ||
        !provider.acceptingReferrals ||
        !provider.domains.includes(need.domain)
      ) {
        throw new Error("Provider cannot accept this referral.");
      }
    }

    const now = this.dependencies.now();

    const referral: ServiceReferral = {
      referralId: this.dependencies.createId(),
      needId,
      providerId,
      domain: need.domain,
      status: "PENDING",
      createdAt: now,
      updatedAt: now,
    };

    householdCase.referrals.push(referral);

    need.status = "REFERRED";

    this.updateCase(
      householdCase,
      "SERVICE_REFERRAL_CREATED",
      actorId
    );

    return { ...referral };
  }

  /**
   * Record a provider's referral response.
   */
  updateReferralStatus(
    caseId: string,
    referralId: string,
    status: ServiceReferral["status"],
    actorId: string
  ): ServiceReferral {
    const householdCase = this.requireCase(caseId);

    const referral = householdCase.referrals.find(
      item => item.referralId === referralId
    );

    if (!referral) {
      throw new Error("Referral not found.");
    }

    if (
      referral.status === "COMPLETED" ||
      referral.status === "DECLINED"
    ) {
      throw new Error("Referral is already terminal.");
    }

    if (
      status === "ACCEPTED" &&
      !referral.providerId
    ) {
      throw new Error("A provider must be assigned first.");
    }

    referral.status = status;
    referral.updatedAt = this.dependencies.now();

    if (status === "COMPLETED") {
      const need = householdCase.needs.find(
        item => item.needId === referral.needId
      );

      if (need) {
        need.status = "RESOLVED";
      }
    }

    this.updateCase(
      householdCase,
      "REFERRAL_STATUS_UPDATED",
      actorId
    );

    return { ...referral };
  }

  /**
   * Require an authorized human reviewer
   * for consequential case decisions.
   */
  recordHumanReview(
    caseId: string,
    reviewerId: string,
    action: string,
    authorized: boolean
  ): HumanReview {
    if (!authorized || !reviewerId || !action) {
      throw new Error("Authorized human review required.");
    }

    const householdCase = this.requireCase(caseId);

    const review: HumanReview = {
      reviewId: this.dependencies.createId(),
      reviewerId,
      action,
      authorizedAt: this.dependencies.now(),
    };

    householdCase.reviews.push(review);

    this.updateCase(
      householdCase,
      "HUMAN_REVIEW_RECORDED",
      reviewerId
    );

    return { ...review };
  }

  /**
   * Calculate service completion progress.
   */
  getProgress(caseId: string) {
    const householdCase = this.requireCase(caseId);

    const total = householdCase.needs.length;

    const resolved = householdCase.needs.filter(
      need => need.status === "RESOLVED"
    ).length;

    return {
      totalNeeds: total,
      resolvedNeeds: resolved,
      outstandingNeeds: total - resolved,
      completionPercentage:
        total === 0 ? 0 : Math.round((resolved / total) * 100),
    };
  }

  /**
   * Retrieve a defensive copy of a case.
   */
  getCase(caseId: string): HouseholdCase {
    const householdCase = this.requireCase(caseId);

    return structuredClone(householdCase);
  }

  /**
   * Retrieve audit events for a case.
   */
  getAuditHistory(caseId: string): AuditEvent[] {
    this.requireCase(caseId);

    return this.audit
      .filter(event => event.caseId === caseId)
      .map(event => ({ ...event }));
  }

  /**
   * Central case mutation and audit mechanism.
   */
  private updateCase(
    householdCase: HouseholdCase,
    action: string,
    actorId: string
  ): void {
    const previousVersion = householdCase.version;

    householdCase.version += 1;
    householdCase.updatedAt = this.dependencies.now();

    this.recordAudit(
      householdCase,
      action,
      actorId,
      previousVersion
    );
  }

  private recordAudit(
    householdCase: HouseholdCase,
    action: string,
    actorId: string,
    previousVersion: number
  ): void {
    this.audit.push({
      eventId: this.dependencies.createId(),
      caseId: householdCase.caseId,
      action,
      actorId,
      timestamp: this.dependencies.now(),
      previousVersion,
      resultingVersion: householdCase.version,
    });
  }

  private requireCase(caseId: string): HouseholdCase {
    const householdCase = this.cases.get(caseId);

    if (!householdCase) {
      throw new Error("Household case not found.");
    }

    return householdCase;
  }

  private findNeed(needId: string): ServiceNeed | undefined {
    for (const householdCase of this.cases.values()) {
      const need = householdCase.needs.find(
        item => item.needId === needId
      );

      if (need) return need;
    }

    return undefined;
  }
}
