
/**
 * BEAST System 3.0
 * Service Continuity Engine
 *
 * Maintains continuity plans for households receiving or seeking services.
 * Tracks service periods, interruption risks, recovery actions, and
 * follow-up responsibilities.
 *
 * This is an in-memory reference implementation.
 * It does not guarantee service availability or make benefit decisions.
 * Production deployment requires durable storage, authenticated users,
 * authorization enforcement, consent controls, and operational escalation.
 */

export type ContinuityPlanStatus =
  | "ACTIVE"
  | "AT_RISK"
  | "INTERRUPTED"
  | "RECOVERY_IN_PROGRESS"
  | "STABLE"
  | "CLOSED";

export type ContinuityRiskLevel =
  | "LOW"
  | "MODERATE"
  | "HIGH"
  | "CRITICAL";

export type ContinuityActionStatus =
  | "OPEN"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CANCELLED";

export type ContinuityEventType =
  | "PLAN_CREATED"
  | "SERVICE_ADDED"
  | "RISK_IDENTIFIED"
  | "RISK_UPDATED"
  | "INTERRUPTION_REPORTED"
  | "RECOVERY_STARTED"
  | "ACTION_CREATED"
  | "ACTION_UPDATED"
  | "SERVICE_RESTORED"
  | "REVIEW_SCHEDULED"
  | "PLAN_STABILIZED"
  | "PLAN_CLOSED";

export interface ContinuityService {
  serviceId: string;
  domain: string;
  providerId?: string;
  serviceName: string;
  startDate: string;
  expectedEndDate?: string;
  status:
    | "PENDING"
    | "ACTIVE"
    | "ENDING_SOON"
    | "INTERRUPTED"
    | "ENDED"
    | "RESTORED";
  interruptionReason?: string;
  lastConfirmedAt: string;
}

export interface ContinuityRisk {
  riskId: string;
  description: string;
  domain: string;
  level: ContinuityRiskLevel;
  identifiedAt: string;
  identifiedBy: string;
  mitigationPlan?: string;
  resolvedAt?: string;
}

export interface ContinuityAction {
  actionId: string;
  title: string;
  description: string;
  assignedTo: string;
  dueAt: string;
  status: ContinuityActionStatus;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  relatedServiceId?: string;
  relatedRiskId?: string;
}

export interface ContinuityPlan {
  planId: string;
  householdReference: string;
  status: ContinuityPlanStatus;
  overallRisk: ContinuityRiskLevel;
  createdAt: string;
  updatedAt: string;
  nextReviewAt?: string;
  services: ContinuityService[];
  risks: ContinuityRisk[];
  actions: ContinuityAction[];
  version: number;
}

export interface ContinuityAuthorizationPort {
  can(
    actorId: string,
    action:
      | "CREATE_PLAN"
      | "UPDATE_PLAN"
      | "MANAGE_SERVICES"
      | "MANAGE_RISKS"
      | "MANAGE_ACTIONS"
      | "CLOSE_PLAN"
  ): Promise<boolean>;
}

export interface ContinuityDependencies {
  authorization: ContinuityAuthorizationPort;
  clock?: () => Date;
  createId?: () => string;
  endingSoonThresholdDays?: number;
}

export interface CreateContinuityPlanRequest {
  householdReference: string;
  actorId: string;
}

export interface AddContinuityServiceRequest {
  planId: string;
  actorId: string;
  domain: string;
  serviceName: string;
  providerId?: string;
  startDate: string;
  expectedEndDate?: string;
}

export interface IdentifyContinuityRiskRequest {
  planId: string;
  actorId: string;
  description: string;
  domain: string;
  level: ContinuityRiskLevel;
  mitigationPlan?: string;
}

export interface CreateContinuityActionRequest {
  planId: string;
  actorId: string;
  title: string;
  description: string;
  assignedTo: string;
  dueAt: string;
  relatedServiceId?: string;
  relatedRiskId?: string;
}

export interface ContinuityEvent {
  eventId: string;
  planId: string;
  type: ContinuityEventType;
  actorId: string;
  occurredAt: string;
  details?: Record<string, string>;
}

export interface ContinuitySummary {
  totalPlans: number;
  activePlans: number;
  atRiskPlans: number;
  interruptedPlans: number;
  recoveryPlans: number;
  stablePlans: number;
  activeServices: number;
  endingSoonServices: number;
  interruptedServices: number;
  unresolvedRisks: number;
  openActions: number;
  overdueActions: number;
}

export class ServiceContinuityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceContinuityError";
  }
}

export class ServiceContinuityEngine {
  private readonly plans = new Map<string, ContinuityPlan>();
  private readonly events: ContinuityEvent[] = [];

  private readonly clock: () => Date;
  private readonly createId: () => string;
  private readonly endingSoonDays: number;

  constructor(
    private readonly dependencies: ContinuityDependencies
  ) {
    this.clock = dependencies.clock ?? (() => new Date());
    this.createId =
      dependencies.createId ??
      (() => crypto.randomUUID());

    this.endingSoonDays =
      dependencies.endingSoonThresholdDays ?? 30;

    if (
      !Number.isInteger(this.endingSoonDays) ||
      this.endingSoonDays < 1
    ) {
      throw new ServiceContinuityError(
        "Ending-soon threshold must be a positive integer."
      );
    }
  }

  async createPlan(
    request: CreateContinuityPlanRequest
  ): Promise<ContinuityPlan> {
    await this.requirePermission(request.actorId, "CREATE_PLAN");

    const householdReference = this.validateText(
      request.householdReference,
      "Household reference"
    );

    const now = this.clock().toISOString();
    const planId = this.createId();

    if (this.plans.has(planId)) {
      throw new ServiceContinuityError(
        "Generated continuity plan identifier already exists."
      );
    }

    const plan: ContinuityPlan = {
      planId,
      householdReference,
      status: "ACTIVE",
      overallRisk: "LOW",
      createdAt: now,
      updatedAt: now,
      services: [],
      risks: [],
      actions: [],
      version: 1
    };

    this.plans.set(planId, plan);

    this.recordEvent(planId, "PLAN_CREATED", request.actorId);

    return this.copyPlan(plan);
  }

  async addService(
    request: AddContinuityServiceRequest
  ): Promise<ContinuityService> {
    await this.requirePermission(
      request.actorId,
      "MANAGE_SERVICES"
    );

    const plan = this.requirePlan(request.planId);
    this.requireOpen(plan);

    const startDate = this.parseDate(
      request.startDate,
      "Service start date"
    );

    const expectedEndDate = request.expectedEndDate
      ? this.parseDate(
          request.expectedEndDate,
          "Expected service end date"
        )
      : undefined;

    if (
      expectedEndDate &&
      new Date(expectedEndDate).getTime() <
        new Date(startDate).getTime()
    ) {
      throw new ServiceContinuityError(
        "Service end date cannot precede its start date."
      );
    }

    const service: ContinuityService = {
      serviceId: this.createId(),
      domain: this.validateText(request.domain, "Service domain"),
      providerId: request.providerId
        ? this.validateText(request.providerId, "Provider identifier")
        : undefined,
      serviceName: this.validateText(
        request.serviceName,
        "Service name"
      ),
      startDate,
      expectedEndDate,
      status: "PENDING",
      lastConfirmedAt: this.clock().toISOString()
    };

    plan.services.push(service);
    this.touch(plan);
    this.refreshPlanStatus(plan);

    this.recordEvent(plan.planId, "SERVICE_ADDED", request.actorId, {
      serviceId: service.serviceId,
      domain: service.domain
    });

    return { ...service };
  }

  async confirmServiceActive(
    planId: string,
    serviceId: string,
    actorId: string
  ): Promise<ContinuityService> {
    await this.requirePermission(actorId, "MANAGE_SERVICES");

    const plan = this.requirePlan(planId);
    this.requireOpen(plan);

    const service = this.requireService(plan, serviceId);

    if (service.status === "ENDED") {
      throw new ServiceContinuityError(
        "An ended service requires a new service record."
      );
    }

    service.status = "ACTIVE";
    service.interruptionReason = undefined;
    service.lastConfirmedAt = this.clock().toISOString();

    this.touch(plan);
    this.refreshPlanStatus(plan);

    return { ...service };
  }

  async identifyRisk(
    request: IdentifyContinuityRiskRequest
  ): Promise<ContinuityRisk> {
    await this.requirePermission(request.actorId, "MANAGE_RISKS");

    const plan = this.requirePlan(request.planId);
    this.requireOpen(plan);

    this.validateRiskLevel(request.level);

    const risk: ContinuityRisk = {
      riskId: this.createId(),
      description: this.validateText(
        request.description,
        "Risk description"
      ),
      domain: this.validateText(request.domain, "Risk domain"),
      level: request.level,
      identifiedAt: this.clock().toISOString(),
      identifiedBy: request.actorId,
      mitigationPlan: request.mitigationPlan
        ? this.validateText(
            request.mitigationPlan,
            "Mitigation plan"
          )
        : undefined
    };

    plan.risks.push(risk);
    this.touch(plan);
    this.refreshPlanStatus(plan);

    this.recordEvent(plan.planId, "RISK_IDENTIFIED", request.actorId, {
      riskId: risk.riskId,
      level: risk.level,
      domain: risk.domain
    });

    return { ...risk };
  }

  async updateRiskLevel(
    planId: string,
    riskId: string,
    level: ContinuityRiskLevel,
    actorId: string
  ): Promise<ContinuityRisk> {
    await this.requirePermission(actorId, "MANAGE_RISKS");

    const plan = this.requirePlan(planId);
    this.requireOpen(plan);
    this.validateRiskLevel(level);

    const risk = this.requireRisk(plan, riskId);
    risk.level = level;

    this.touch(plan);
    this.refreshPlanStatus(plan);

    this.recordEvent(plan.planId, "RISK_UPDATED", actorId, {
      riskId,
      level
    });

    return { ...risk };
  }

  async resolveRisk(
    planId: string,
    riskId: string,
    actorId: string
  ): Promise<ContinuityRisk> {
    await this.requirePermission(actorId, "MANAGE_RISKS");

    const plan = this.requirePlan(planId);
    this.requireOpen(plan);

    const risk = this.requireRisk(plan, riskId);

    if (risk.resolvedAt) {
      throw new ServiceContinuityError("Risk is already resolved.");
    }

    risk.resolvedAt = this.clock().toISOString();

    this.touch(plan);
    this.refreshPlanStatus(plan);

    return { ...risk };
  }

  /**
   * Records an interruption. It does not assume that a replacement
   * service is available.
   */
  async reportInterruption(
    planId: string,
    serviceId: string,
    actorId: string,
    reason: string
  ): Promise<ContinuityService> {
    await this.requirePermission(actorId, "MANAGE_SERVICES");

    const plan = this.requirePlan(planId);
    this.requireOpen(plan);

    const service = this.requireService(plan, serviceId);

    if (
      service.status === "ENDED" ||
      service.status === "INTERRUPTED"
    ) {
      throw new ServiceContinuityError(
        "Service is already ended or interrupted."
      );
    }

    service.status = "INTERRUPTED";
    service.interruptionReason = this.validateText(
      reason,
      "Interruption reason"
    );

    this.touch(plan);
    this.refreshPlanStatus(plan);

    this.recordEvent(
      plan.planId,
      "INTERRUPTION_REPORTED",
      actorId,
      {
        serviceId,
        reason: service.interruptionReason
      }
    );

    return { ...service };
  }

  async markServiceEnded(
    planId: string,
    serviceId: string,
    actorId: string
  ): Promise<ContinuityService> {
    await this.requirePermission(actorId, "MANAGE_SERVICES");

    const plan = this.requirePlan(planId);
    this.requireOpen(plan);

    const service = this.requireService(plan, serviceId);

    service.status = "ENDED";
    service.lastConfirmedAt = this.clock().toISOString();

    this.touch(plan);
    this.refreshPlanStatus(plan);

    return { ...service };
  }

  async createRecoveryAction(
    request: CreateContinuityActionRequest
  ): Promise<ContinuityAction> {
    await this.requirePermission(
      request.actorId,
      "MANAGE_ACTIONS"
    );

    const plan = this.requirePlan(request.planId);
    this.requireOpen(plan);

    if (request.relatedServiceId) {
      this.requireService(plan, request.relatedServiceId);
    }

    if (request.relatedRiskId) {
      this.requireRisk(plan, request.relatedRiskId);
    }

    const action: ContinuityAction = {
      actionId: this.createId(),
      title: this.validateText(request.title, "Action title"),
      description: this.validateText(
        request.description,
        "Action description"
      ),
      assignedTo: this.validateText(
        request.assignedTo,
        "Assigned worker"
      ),
      dueAt: this.parseDate(request.dueAt, "Action due date"),
      status: "OPEN",
      createdAt: this.clock().toISOString(),
      updatedAt: this.clock().toISOString(),
      relatedServiceId: request.relatedServiceId,
      relatedRiskId: request.relatedRiskId
    };

    plan.actions.push(action);

    if (plan.status === "INTERRUPTED" || plan.status === "AT_RISK") {
      plan.status = "RECOVERY_IN_PROGRESS";
    }

    this.touch(plan);

    this.recordEvent(plan.planId, "ACTION_CREATED", request.actorId, {
      actionId: action.actionId,
      assignedTo: action.assignedTo
    });

    return { ...action };
  }

  async updateRecoveryAction(
    planId: string,
    actionId: string,
    status: ContinuityActionStatus,
    actorId: string
  ): Promise<ContinuityAction> {
    await this.requirePermission(actorId, "MANAGE_ACTIONS");

    const plan = this.requirePlan(planId);
    this.requireOpen(plan);

    const action = this.requireAction(plan, actionId);

    if (action.status === "COMPLETED" && status !== "COMPLETED") {
      throw new ServiceContinuityError(
        "A completed action cannot be reopened through this operation."
      );
    }

    action.status = status;
    action.updatedAt = this.clock().toISOString();

    if (status === "COMPLETED") {
      action.completedAt = action.updatedAt;
    }

    this.touch(plan);
    this.refreshPlanStatus(plan);

    this.recordEvent(plan.planId, "ACTION_UPDATED", actorId, {
      actionId,
      status
    });

    return { ...action };
  }

  /**
   * Marks a service restored only after a responsible actor confirms it.
   * This does not automatically resolve other household risks.
   */
  async restoreService(
    planId: string,
    serviceId: string,
    actorId: string
  ): Promise<ContinuityService> {
    await this.requirePermission(actorId, "MANAGE_SERVICES");

    const plan = this.requirePlan(planId);
    this.requireOpen(plan);

    const service = this.requireService(plan, serviceId);

    if (service.status !== "INTERRUPTED") {
      throw new ServiceContinuityError(
        "Only an interrupted service can be marked restored."
      );
    }

    service.status = "RESTORED";
    service.interruptionReason = undefined;
    service.lastConfirmedAt = this.clock().toISOString();

    this.touch(plan);
    this.refreshPlanStatus(plan);

    this.recordEvent(plan.planId, "SERVICE_RESTORED", actorId, {
      serviceId
    });

    return { ...service };
  }

  async scheduleReview(
    planId: string,
    reviewAt: string,
    actorId: string
  ): Promise<ContinuityPlan> {
    await this.requirePermission(actorId, "UPDATE_PLAN");

    const plan = this.requirePlan(planId);
    this.requireOpen(plan);

    plan.nextReviewAt = this.parseDate(
      reviewAt,
      "Continuity review date"
    );

    this.touch(plan);

    this.recordEvent(plan.planId, "REVIEW_SCHEDULED", actorId, {
      reviewAt: plan.nextReviewAt
    });

    return this.copyPlan(plan);
  }

  /**
   * Stabilization requires no active high/critical risks,
   * no interrupted or ending services, and no open recovery actions.
   */
  async markStable(
    planId: string,
    actorId: string
  ): Promise<ContinuityPlan> {
    await this.requirePermission(actorId, "UPDATE_PLAN");

    const plan = this.requirePlan(planId);
    this.requireOpen(plan);

    const unresolvedHighRisks = plan.risks.some(
      (risk) =>
        !risk.resolvedAt &&
        (risk.level === "HIGH" || risk.level === "CRITICAL")
    );

    const serviceProblems = plan.services.some(
      (service) =>
        service.status === "INTERRUPTED" ||
        service.status === "ENDING_SOON" ||
        service.status === "ENDED"
    );

    const openActions = plan.actions.some(
      (action) =>
        action.status === "OPEN" ||
        action.status === "IN_PROGRESS"
    );

    if (unresolvedHighRisks || serviceProblems || openActions) {
      throw new ServiceContinuityError(
        "The plan still contains unresolved service risks or recovery actions."
      );
    }

    plan.status = "STABLE";
    plan.overallRisk = "LOW";

    this.touch(plan);

    this.recordEvent(plan.planId, "PLAN_STABILIZED", actorId);

    return this.copyPlan(plan);
  }

  async closePlan(
    planId: string,
    actorId: string,
    reason: string
  ): Promise<ContinuityPlan> {
    await this.requirePermission(actorId, "CLOSE_PLAN");

    const plan = this.requirePlan(planId);

    if (plan.status === "CLOSED") {
      throw new ServiceContinuityError("Plan is already closed.");
    }

    const activeActions = plan.actions.some(
      (action) =>
        action.status === "OPEN" ||
        action.status === "IN_PROGRESS"
    );

    if (activeActions) {
      throw new ServiceContinuityError(
        "Open recovery actions must be resolved before closing the plan."
      );
    }

    plan.status = "CLOSED";
    this.touch(plan);

    this.recordEvent(plan.planId, "PLAN_CLOSED", actorId, {
      reason: this.validateText(reason, "Closure reason")
    });

    return this.copyPlan(plan);
  }

  /**
   * Refreshes service end-date warnings.
   * This method should be called by a scheduled application job.
   */
  refreshEndingSoonStatuses(asOf: Date = this.clock()): number {
    let changed = 0;

    for (const plan of this.plans.values()) {
      if (plan.status === "CLOSED") continue;

      for (const service of plan.services) {
        if (
          service.status !== "ACTIVE" ||
          !service.expectedEndDate
        ) {
          continue;
        }

        const daysRemaining =
          (new Date(service.expectedEndDate).getTime() -
            asOf.getTime()) /
          (1000 * 60 * 60 * 24);

        if (daysRemaining >= 0 && daysRemaining <= this.endingSoonDays) {
          service.status = "ENDING_SOON";
          changed += 1;
        }
      }

      if (changed > 0) {
        this.touch(plan);
        this.refreshPlanStatus(plan);
      }
    }

    return changed;
  }

  getPlan(planId: string): ContinuityPlan {
    return this.copyPlan(this.requirePlan(planId));
  }

  getHouseholdPlans(
    householdReference: string
  ): ContinuityPlan[] {
    return Array.from(this.plans.values())
      .filter(
        (plan) => plan.householdReference === householdReference
      )
      .map((plan) => this.copyPlan(plan));
  }

  getOverdueActions(
    asOf: Date = this.clock()
  ): ContinuityAction[] {
    const now = asOf.getTime();

    return Array.from(this.plans.values()).flatMap((plan) =>
      plan.actions
        .filter(
          (action) =>
            action.status !== "COMPLETED" &&
            action.status !== "CANCELLED" &&
            new Date(action.dueAt).getTime() < now
        )
        .map((action) => ({ ...action }))
    );
  }

  getSummary(
    asOf: Date = this.clock()
  ): ContinuitySummary {
    const plans = Array.from(this.plans.values());
    const services = plans.flatMap((plan) => plan.services);
    const risks = plans.flatMap((plan) => plan.risks);
    const actions = plans.flatMap((plan) => plan.actions);

    return {
      totalPlans: plans.length,
      activePlans: plans.filter(
        (plan) => plan.status === "ACTIVE"
      ).length,
      atRiskPlans: plans.filter(
        (plan) => plan.status === "AT_RISK"
      ).length,
      interruptedPlans: plans.filter(
        (plan) => plan.status === "INTERRUPTED"
      ).length,
      recoveryPlans: plans.filter(
        (plan) => plan.status === "RECOVERY_IN_PROGRESS"
      ).length,
      stablePlans: plans.filter(
        (plan) => plan.status === "STABLE"
      ).length,
      activeServices: services.filter(
        (service) => service.status === "ACTIVE"
      ).length,
      endingSoonServices: services.filter(
        (service) => service.status === "ENDING_SOON"
      ).length,
      interruptedServices: services.filter(
        (service) => service.status === "INTERRUPTED"
      ).length,
      unresolvedRisks: risks.filter(
        (risk) => !risk.resolvedAt
      ).length,
      openActions: actions.filter(
        (action) =>
          action.status === "OPEN" ||
          action.status === "IN_PROGRESS"
      ).length,
      overdueActions: this.getOverdueActions(asOf).length
    };
  }

  getEventHistory(planId: string): ContinuityEvent[] {
    this.requirePlan(planId);

    return this.events
      .filter((event) => event.planId === planId)
      .map((event) => ({
        ...event,
        details: event.details ? { ...event.details } : undefined
      }));
  }

  private refreshPlanStatus(plan: ContinuityPlan): void {
    const unresolvedRisks = plan.risks.filter(
      (risk) => !risk.resolvedAt
    );

    const interrupted = plan.services.some(
      (service) =>
        service.status === "INTERRUPTED" ||
        service.status === "ENDED"
    );

    const endingSoon = plan.services.some(
      (service) => service.status === "ENDING_SOON"
    );

    const highRisk = unresolvedRisks.some(
      (risk) => risk.level === "HIGH" || risk.level === "CRITICAL"
    );

    plan.overallRisk = unresolvedRisks.some(
      (risk) => risk.level === "CRITICAL"
    )
      ? "CRITICAL"
      : highRisk
        ? "HIGH"
        : unresolvedRisks.some(
            (risk) => risk.level === "MODERATE"
          )
          ? "MODERATE"
          : "LOW";

    if (interrupted) {
      plan.status = "INTERRUPTED";
    } else if (plan.status === "RECOVERY_IN_PROGRESS") {
      return;
    } else if (highRisk || endingSoon) {
      plan.status = "AT_RISK";
    } else if (
      plan.status !== "STABLE" &&
      plan.status !== "CLOSED"
    ) {
      plan.status = "ACTIVE";
    }
  }

  private async requirePermission(
    actorId: string,
    action:
      | "CREATE_PLAN"
      | "UPDATE_PLAN"
      | "MANAGE_SERVICES"
      | "MANAGE_RISKS"
      | "MANAGE_ACTIONS"
      | "CLOSE_PLAN"
  ): Promise<void> {
    this.validateText(actorId, "Actor identifier");

    const allowed = await this.dependencies.authorization.can(
      actorId,
      action
    );

    if (!allowed) {
      throw new ServiceContinuityError(
        `Actor is not authorized to perform ${action}.`
      );
    }
  }

  private requirePlan(planId: string): ContinuityPlan {
    const plan = this.plans.get(planId);

    if (!plan) {
      throw new ServiceContinuityError(
        "Continuity plan not found."
      );
    }

    return plan;
  }

  private requireOpen(plan: ContinuityPlan): void {
    if (plan.status === "CLOSED") {
      throw new ServiceContinuityError(
        "The continuity plan is closed."
      );
    }
  }

  private requireService(
    plan: ContinuityPlan,
    serviceId: string
  ): ContinuityService {
    const service = plan.services.find(
      (candidate) => candidate.serviceId === serviceId
    );

    if (!service) {
      throw new ServiceContinuityError(
        "Service record not found."
      );
    }

    return service;
  }

  private requireRisk(
    plan: ContinuityPlan,
    riskId: string
  ): ContinuityRisk {
    const risk = plan.risks.find(
      (candidate) => candidate.riskId === riskId
    );

    if (!risk) {
      throw new ServiceContinuityError("Risk record not found.");
    }

    return risk;
  }

  private requireAction(
    plan: ContinuityPlan,
    actionId: string
  ): ContinuityAction {
    const action = plan.actions.find(
      (candidate) => candidate.actionId === actionId
    );

    if (!action) {
      throw new ServiceContinuityError("Recovery action not found.");
    }

    return action;
  }

  private recordEvent(
    planId: string,
    type: ContinuityEventType,
    actorId: string,
    details?: Record<string, string>
  ): void {
    this.events.push({
      eventId: this.createId(),
      planId,
      type,
      actorId,
      occurredAt: this.clock().toISOString(),
      details: details ? { ...details } : undefined
    });
  }

  private touch(plan: ContinuityPlan): void {
    plan.updatedAt = this.clock().toISOString();
    plan.version += 1;
  }

  private parseDate(value: string, field: string): string {
    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      throw new ServiceContinuityError(
        `${field} must be a valid date.`
      );
    }

    return date.toISOString();
  }

  private validateText(value: string, field: string): string {
    const cleaned = value?.trim();

    if (!cleaned || cleaned.length > 500) {
      throw new ServiceContinuityError(
        `${field} must contain between 1 and 500 characters.`
      );
    }

    return cleaned;
  }

  private validateRiskLevel(level: ContinuityRiskLevel): void {
    if (
      !["LOW", "MODERATE", "HIGH", "CRITICAL"].includes(level)
    ) {
      throw new ServiceContinuityError(
        "Invalid continuity risk level."
      );
    }
  }

  private copyPlan(plan: ContinuityPlan): ContinuityPlan {
    return {
      ...plan,
      services: plan.services.map((service) => ({ ...service })),
      risks: plan.risks.map((risk) => ({ ...risk })),
      actions: plan.actions.map((action) => ({ ...action }))
    };
  }
}
