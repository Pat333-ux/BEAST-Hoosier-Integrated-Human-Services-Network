
/**
 * BEAST System 3.0
 * Human Services Case Management Engine
 *
 * Coordinates household cases, assigned workers, needs, referrals,
 * milestones, follow-up tasks, and service barriers.
 *
 * Reference implementation:
 * - In-memory storage only.
 * - Authorization is delegated to an injected authorization service.
 * - Does not make government eligibility, medical, or legal determinations.
 * - Does not mark a household need resolved merely because a referral exists.
 */

export type CaseLifecycleStatus =
  | "OPEN"
  | "ACTIVE"
  | "WAITING_FOR_SERVICES"
  | "REVIEW_REQUIRED"
  | "CLOSED"
  | "REOPENED";

export type CaseNeedStatus =
  | "IDENTIFIED"
  | "IN_PROGRESS"
  | "SERVICE_CONNECTED"
  | "RESOLVED"
  | "UNRESOLVED";

export type CasePriority = "LOW" | "NORMAL" | "HIGH" | "URGENT";

export type CaseTaskStatus =
  | "OPEN"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CANCELLED";

export type CaseMilestoneType =
  | "INTAKE_COMPLETED"
  | "NEEDS_ASSESSED"
  | "WORKER_ASSIGNED"
  | "REFERRAL_CREATED"
  | "SERVICE_STARTED"
  | "SERVICE_DELIVERED"
  | "CASE_REVIEWED"
  | "CASE_CLOSED"
  | "CUSTOM";

export interface CaseManagementNeed {
  needId: string;
  domain: string;
  description: string;
  priority: CasePriority;
  status: CaseNeedStatus;
  createdAt: string;
  updatedAt: string;
  linkedReferralIds: string[];
  resolutionNote?: string;
}

export interface CaseManagementTask {
  taskId: string;
  title: string;
  description?: string;
  assignedTo: string;
  dueAt: string;
  status: CaseTaskStatus;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface CaseMilestone {
  milestoneId: string;
  type: CaseMilestoneType;
  label: string;
  occurredAt: string;
  actorId: string;
  note?: string;
}

export interface CaseBarrier {
  barrierId: string;
  description: string;
  domain: string;
  priority: CasePriority;
  identifiedAt: string;
  identifiedBy: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolutionNote?: string;
}

export interface ManagedHouseholdCase {
  caseId: string;
  householdReference: string;
  status: CaseLifecycleStatus;
  priority: CasePriority;
  assignedWorkerId?: string;
  createdAt: string;
  updatedAt: string;
  nextReviewAt?: string;
  needs: CaseManagementNeed[];
  tasks: CaseManagementTask[];
  milestones: CaseMilestone[];
  barriers: CaseBarrier[];
  linkedReferralIds: string[];
  version: number;
}

export type CaseAction =
  | "CREATE_CASE"
  | "UPDATE_CASE"
  | "ASSIGN_WORKER"
  | "MANAGE_NEEDS"
  | "MANAGE_TASKS"
  | "MANAGE_BARRIERS"
  | "LINK_REFERRAL"
  | "CLOSE_CASE"
  | "REOPEN_CASE";

export interface CaseAuthorizationPort {
  can(actorId: string, action: CaseAction): Promise<boolean>;
}

export interface CaseManagementDependencies {
  authorization: CaseAuthorizationPort;
  clock?: () => Date;
  createId?: () => string;
}

export interface CreateManagedCaseRequest {
  householdReference: string;
  priority: CasePriority;
  actorId: string;
}

export interface AddCaseNeedRequest {
  caseId: string;
  actorId: string;
  domain: string;
  description: string;
  priority: CasePriority;
}

export interface CreateCaseTaskRequest {
  caseId: string;
  actorId: string;
  title: string;
  description?: string;
  assignedTo: string;
  dueAt: string;
}

export interface AddCaseBarrierRequest {
  caseId: string;
  actorId: string;
  description: string;
  domain: string;
  priority: CasePriority;
}

export interface CaseManagementEvent {
  eventId: string;
  caseId: string;
  eventType:
    | "CASE_CREATED"
    | "WORKER_ASSIGNED"
    | "CASE_STATUS_CHANGED"
    | "NEED_ADDED"
    | "NEED_STATUS_CHANGED"
    | "REFERRAL_LINKED"
    | "TASK_CREATED"
    | "TASK_UPDATED"
    | "BARRIER_IDENTIFIED"
    | "BARRIER_RESOLVED"
    | "MILESTONE_RECORDED"
    | "CASE_REVIEW_SCHEDULED"
    | "CASE_CLOSED"
    | "CASE_REOPENED";
  actorId: string;
  occurredAt: string;
  details?: Record<string, string>;
}

export interface CaseManagementSummary {
  totalCases: number;
  openCases: number;
  activeCases: number;
  waitingForServices: number;
  reviewRequired: number;
  closedCases: number;
  totalNeeds: number;
  unresolvedNeeds: number;
  openTasks: number;
  overdueTasks: number;
  activeBarriers: number;
}

export class CaseManagementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CaseManagementError";
  }
}

export class HumanServicesCaseManagementEngine {
  private readonly cases = new Map<string, ManagedHouseholdCase>();
  private readonly events: CaseManagementEvent[] = [];

  private readonly clock: () => Date;
  private readonly createId: () => string;

  constructor(
    private readonly dependencies: CaseManagementDependencies
  ) {
    this.clock = dependencies.clock ?? (() => new Date());
    this.createId =
      dependencies.createId ??
      (() => crypto.randomUUID());
  }

  /**
   * Opens a case for a household reference.
   * Use a non-identifying internal reference rather than a person's name,
   * Social Security number, or other sensitive identifier.
   */
  async createCase(
    request: CreateManagedCaseRequest
  ): Promise<ManagedHouseholdCase> {
    await this.requirePermission(request.actorId, "CREATE_CASE");

    const householdReference = this.validateText(
      request.householdReference,
      "Household reference"
    );

    this.validatePriority(request.priority);

    const now = this.clock().toISOString();
    const caseId = this.createId();

    if (this.cases.has(caseId)) {
      throw new CaseManagementError(
        "Generated case identifier already exists."
      );
    }

    const managedCase: ManagedHouseholdCase = {
      caseId,
      householdReference,
      status: "OPEN",
      priority: request.priority,
      createdAt: now,
      updatedAt: now,
      needs: [],
      tasks: [],
      milestones: [],
      barriers: [],
      linkedReferralIds: [],
      version: 1
    };

    this.cases.set(caseId, managedCase);

    this.recordEvent(caseId, "CASE_CREATED", request.actorId);

    this.addMilestoneInternal(
      managedCase,
      "CUSTOM",
      "Household case opened",
      request.actorId
    );

    return this.copyCase(managedCase);
  }

  /**
   * Assigns a responsible worker to the case.
   */
  async assignWorker(
    caseId: string,
    workerId: string,
    actorId: string
  ): Promise<ManagedHouseholdCase> {
    await this.requirePermission(actorId, "ASSIGN_WORKER");

    const managedCase = this.requireCase(caseId);
    const assignedWorkerId = this.validateText(
      workerId,
      "Worker identifier"
    );

    const updated = this.updateCase(managedCase, {
      assignedWorkerId,
      status:
        managedCase.status === "OPEN"
          ? "ACTIVE"
          : managedCase.status
    });

    this.recordEvent(caseId, "WORKER_ASSIGNED", actorId, {
      workerId: assignedWorkerId
    });

    this.addMilestoneInternal(
      updated,
      "WORKER_ASSIGNED",
      "Responsible worker assigned",
      actorId
    );

    return this.copyCase(updated);
  }

  /**
   * Adds a need to the household case.
   */
  async addNeed(
    request: AddCaseNeedRequest
  ): Promise<CaseManagementNeed> {
    await this.requirePermission(request.actorId, "MANAGE_NEEDS");

    const managedCase = this.requireCase(request.caseId);

    const need: CaseManagementNeed = {
      needId: this.createId(),
      domain: this.validateText(request.domain, "Need domain"),
      description: this.validateText(
        request.description,
        "Need description"
      ),
      priority: request.priority,
      status: "IDENTIFIED",
      createdAt: this.clock().toISOString(),
      updatedAt: this.clock().toISOString(),
      linkedReferralIds: []
    };

    this.validatePriority(need.priority);

    managedCase.needs.push(need);

    this.touch(managedCase);

    this.recordEvent(managedCase.caseId, "NEED_ADDED", request.actorId, {
      needId: need.needId,
      domain: need.domain,
      priority: need.priority
    });

    return { ...need, linkedReferralIds: [] };
  }

  /**
   * Changes the progress state of a need.
   *
   * RESOLVED requires a human-entered resolution note.
   * Referral creation alone must not be treated as resolution.
   */
  async updateNeedStatus(
    caseId: string,
    needId: string,
    status: CaseNeedStatus,
    actorId: string,
    resolutionNote?: string
  ): Promise<CaseManagementNeed> {
    await this.requirePermission(actorId, "MANAGE_NEEDS");

    const managedCase = this.requireCase(caseId);
    const need = this.requireNeed(managedCase, needId);

    if (need.status === "RESOLVED" && status !== "RESOLVED") {
      throw new CaseManagementError(
        "A resolved need cannot be changed through this operation."
      );
    }

    if (status === "RESOLVED" && !resolutionNote?.trim()) {
      throw new CaseManagementError(
        "A resolution note is required to mark a need resolved."
      );
    }

    need.status = status;
    need.updatedAt = this.clock().toISOString();

    if (status === "RESOLVED") {
      need.resolutionNote = this.validateText(
        resolutionNote!,
        "Resolution note"
      );
    }

    this.touch(managedCase);

    this.recordEvent(caseId, "NEED_STATUS_CHANGED", actorId, {
      needId,
      status
    });

    return {
      ...need,
      linkedReferralIds: [...need.linkedReferralIds]
    };
  }

  /**
   * Links an existing referral record to a case and a specific need.
   * This does not create the referral or change the need to resolved.
   */
  async linkReferral(
    caseId: string,
    needId: string,
    referralId: string,
    actorId: string
  ): Promise<ManagedHouseholdCase> {
    await this.requirePermission(actorId, "LINK_REFERRAL");

    const managedCase = this.requireCase(caseId);
    const need = this.requireNeed(managedCase, needId);
    const validatedReferralId = this.validateText(
      referralId,
      "Referral identifier"
    );

    if (managedCase.linkedReferralIds.includes(validatedReferralId)) {
      throw new CaseManagementError(
        "This referral is already linked to the case."
      );
    }

    managedCase.linkedReferralIds.push(validatedReferralId);
    need.linkedReferralIds.push(validatedReferralId);

    if (need.status === "IDENTIFIED") {
      need.status = "IN_PROGRESS";
      need.updatedAt = this.clock().toISOString();
    }

    this.touch(managedCase);

    this.recordEvent(caseId, "REFERRAL_LINKED", actorId, {
      needId,
      referralId: validatedReferralId
    });

    this.addMilestoneInternal(
      managedCase,
      "REFERRAL_CREATED",
      "Referral linked to household need",
      actorId
    );

    return this.copyCase(managedCase);
  }

  /**
   * Creates a follow-up task for a worker.
   */
  async createTask(
    request: CreateCaseTaskRequest
  ): Promise<CaseManagementTask> {
    await this.requirePermission(request.actorId, "MANAGE_TASKS");

    const managedCase = this.requireCase(request.caseId);
    const dueAt = new Date(request.dueAt);

    if (Number.isNaN(dueAt.getTime())) {
      throw new CaseManagementError("A valid task due date is required.");
    }

    const task: CaseManagementTask = {
      taskId: this.createId(),
      title: this.validateText(request.title, "Task title"),
      description: request.description
        ? this.validateText(request.description, "Task description")
        : undefined,
      assignedTo: this.validateText(
        request.assignedTo,
        "Assigned worker"
      ),
      dueAt: dueAt.toISOString(),
      status: "OPEN",
      createdAt: this.clock().toISOString(),
      updatedAt: this.clock().toISOString()
    };

    managedCase.tasks.push(task);
    this.touch(managedCase);

    this.recordEvent(managedCase.caseId, "TASK_CREATED", request.actorId, {
      taskId: task.taskId,
      assignedTo: task.assignedTo
    });

    return { ...task };
  }

  /**
   * Updates a task. Completion is explicitly recorded with a timestamp.
   */
  async updateTask(
    caseId: string,
    taskId: string,
    status: CaseTaskStatus,
    actorId: string
  ): Promise<CaseManagementTask> {
    await this.requirePermission(actorId, "MANAGE_TASKS");

    const managedCase = this.requireCase(caseId);
    const task = managedCase.tasks.find(
      (candidate) => candidate.taskId === taskId
    );

    if (!task) {
      throw new CaseManagementError("Task not found.");
    }

    if (task.status === "COMPLETED" && status !== "COMPLETED") {
      throw new CaseManagementError(
        "A completed task cannot be reopened through this operation."
      );
    }

    task.status = status;
    task.updatedAt = this.clock().toISOString();

    if (status === "COMPLETED") {
      task.completedAt = task.updatedAt;
    }

    this.touch(managedCase);

    this.recordEvent(caseId, "TASK_UPDATED", actorId, {
      taskId,
      status
    });

    return { ...task };
  }

  /**
   * Records a barrier preventing a household from accessing a service.
   */
  async identifyBarrier(
    request: AddCaseBarrierRequest
  ): Promise<CaseBarrier> {
    await this.requirePermission(request.actorId, "MANAGE_BARRIERS");

    const managedCase = this.requireCase(request.caseId);

    const barrier: CaseBarrier = {
      barrierId: this.createId(),
      description: this.validateText(
        request.description,
        "Barrier description"
      ),
      domain: this.validateText(request.domain, "Barrier domain"),
      priority: request.priority,
      identifiedAt: this.clock().toISOString(),
      identifiedBy: request.actorId
    };

    this.validatePriority(barrier.priority);

    managedCase.barriers.push(barrier);

    if (
      barrier.priority === "URGENT" ||
      barrier.priority === "HIGH"
    ) {
      managedCase.status = "REVIEW_REQUIRED";
    }

    this.touch(managedCase);

    this.recordEvent(
      managedCase.caseId,
      "BARRIER_IDENTIFIED",
      request.actorId,
      {
        barrierId: barrier.barrierId,
        domain: barrier.domain,
        priority: barrier.priority
      }
    );

    return { ...barrier };
  }

  /**
   * Records resolution of a service barrier.
   */
  async resolveBarrier(
    caseId: string,
    barrierId: string,
    actorId: string,
    resolutionNote: string
  ): Promise<CaseBarrier> {
    await this.requirePermission(actorId, "MANAGE_BARRIERS");

    const managedCase = this.requireCase(caseId);
    const barrier = managedCase.barriers.find(
      (candidate) => candidate.barrierId === barrierId
    );

    if (!barrier) {
      throw new CaseManagementError("Barrier not found.");
    }

    if (barrier.resolvedAt) {
      throw new CaseManagementError("Barrier is already resolved.");
    }

    barrier.resolvedAt = this.clock().toISOString();
    barrier.resolvedBy = actorId;
    barrier.resolutionNote = this.validateText(
      resolutionNote,
      "Barrier resolution note"
    );

    this.touch(managedCase);

    this.recordEvent(caseId, "BARRIER_RESOLVED", actorId, {
      barrierId
    });

    return { ...barrier };
  }

  /**
   * Schedules the next case review.
   */
  async scheduleReview(
    caseId: string,
    reviewAt: string,
    actorId: string
  ): Promise<ManagedHouseholdCase> {
    await this.requirePermission(actorId, "UPDATE_CASE");

    const managedCase = this.requireCase(caseId);
    const date = new Date(reviewAt);

    if (Number.isNaN(date.getTime())) {
      throw new CaseManagementError("A valid review date is required.");
    }

    managedCase.nextReviewAt = date.toISOString();

    if (managedCase.status !== "CLOSED") {
      managedCase.status = "ACTIVE";
    }

    this.touch(managedCase);

    this.recordEvent(caseId, "CASE_REVIEW_SCHEDULED", actorId, {
      nextReviewAt: managedCase.nextReviewAt
    });

    return this.copyCase(managedCase);
  }

  /**
   * Closes a case only when no unresolved needs or active barriers remain.
   * A separate authorized review process should verify that closure is
   * appropriate before this operation is permitted.
   */
  async closeCase(
    caseId: string,
    actorId: string,
    closureNote: string
  ): Promise<ManagedHouseholdCase> {
    await this.requirePermission(actorId, "CLOSE_CASE");

    const managedCase = this.requireCase(caseId);

    const unresolvedNeeds = managedCase.needs.filter(
      (need) =>
        need.status !== "RESOLVED" &&
        need.status !== "UNRESOLVED"
    );

    const activeBarriers = managedCase.barriers.filter(
      (barrier) => !barrier.resolvedAt
    );

    if (unresolvedNeeds.length > 0 || activeBarriers.length > 0) {
      throw new CaseManagementError(
        "The case has unresolved needs or active barriers and cannot be closed."
      );
    }

    managedCase.status = "CLOSED";
    this.touch(managedCase);

    this.recordEvent(caseId, "CASE_CLOSED", actorId, {
      closureNote: this.validateText(closureNote, "Closure note")
    });

    this.addMilestoneInternal(
      managedCase,
      "CASE_CLOSED",
      "Household case closed",
      actorId
    );

    return this.copyCase(managedCase);
  }

  /**
   * Reopens a closed case when additional support is needed.
   */
  async reopenCase(
    caseId: string,
    actorId: string,
    reason: string
  ): Promise<ManagedHouseholdCase> {
    await this.requirePermission(actorId, "REOPEN_CASE");

    const managedCase = this.requireCase(caseId);

    if (managedCase.status !== "CLOSED") {
      throw new CaseManagementError(
        "Only a closed case can be reopened."
      );
    }

    managedCase.status = "REOPENED";
    this.touch(managedCase);

    this.recordEvent(caseId, "CASE_REOPENED", actorId, {
      reason: this.validateText(reason, "Reopening reason")
    });

    return this.copyCase(managedCase);
  }

  async recordMilestone(
    caseId: string,
    type: CaseMilestoneType,
    label: string,
    actorId: string,
    note?: string
  ): Promise<CaseMilestone> {
    await this.requirePermission(actorId, "UPDATE_CASE");

    const managedCase = this.requireCase(caseId);

    const milestone = this.addMilestoneInternal(
      managedCase,
      type,
      label,
      actorId,
      note
    );

    this.touch(managedCase);

    this.recordEvent(caseId, "MILESTONE_RECORDED", actorId, {
      milestoneId: milestone.milestoneId,
      type
    });

    return { ...milestone };
  }

  getCase(caseId: string): ManagedHouseholdCase {
    return this.copyCase(this.requireCase(caseId));
  }

  getCasesForWorker(workerId: string): ManagedHouseholdCase[] {
    return Array.from(this.cases.values())
      .filter((managedCase) => managedCase.assignedWorkerId === workerId)
      .map((managedCase) => this.copyCase(managedCase));
  }

  getOverdueTasks(asOf: Date = this.clock()): CaseManagementTask[] {
    const timestamp = asOf.getTime();

    return Array.from(this.cases.values()).flatMap((managedCase) =>
      managedCase.tasks
        .filter(
          (task) =>
            task.status !== "COMPLETED" &&
            task.status !== "CANCELLED" &&
            new Date(task.dueAt).getTime() < timestamp
        )
        .map((task) => ({ ...task }))
    );
  }

  getSummary(asOf: Date = this.clock()): CaseManagementSummary {
    const records = Array.from(this.cases.values());
    const overdueTaskIds = new Set(
      this.getOverdueTasks(asOf).map((task) => task.taskId)
    );

    const allNeeds = records.flatMap((item) => item.needs);
    const allTasks = records.flatMap((item) => item.tasks);
    const allBarriers = records.flatMap((item) => item.barriers);

    return {
      totalCases: records.length,
      openCases: records.filter((item) => item.status === "OPEN").length,
      activeCases: records.filter(
        (item) =>
          item.status === "ACTIVE" ||
          item.status === "REOPENED"
      ).length,
      waitingForServices: records.filter(
        (item) => item.status === "WAITING_FOR_SERVICES"
      ).length,
      reviewRequired: records.filter(
        (item) => item.status === "REVIEW_REQUIRED"
      ).length,
      closedCases: records.filter(
        (item) => item.status === "CLOSED"
      ).length,
      totalNeeds: allNeeds.length,
      unresolvedNeeds: allNeeds.filter(
        (need) =>
          need.status !== "RESOLVED" &&
          need.status !== "UNRESOLVED"
      ).length,
      openTasks: allTasks.filter(
        (task) =>
          task.status === "OPEN" ||
          task.status === "IN_PROGRESS"
      ).length,
      overdueTasks: overdueTaskIds.size,
      activeBarriers: allBarriers.filter(
        (barrier) => !barrier.resolvedAt
      ).length
    };
  }

  getEventHistory(caseId: string): CaseManagementEvent[] {
    this.requireCase(caseId);

    return this.events
      .filter((event) => event.caseId === caseId)
      .map((event) => ({
        ...event,
        details: event.details ? { ...event.details } : undefined
      }));
  }

  private async requirePermission(
    actorId: string,
    action: CaseAction
  ): Promise<void> {
    this.validateText(actorId, "Actor identifier");

    const allowed = await this.dependencies.authorization.can(
      actorId,
      action
    );

    if (!allowed) {
      throw new CaseManagementError(
        `Actor is not authorized to perform ${action}.`
      );
    }
  }

  private requireCase(caseId: string): ManagedHouseholdCase {
    const managedCase = this.cases.get(caseId);

    if (!managedCase) {
      throw new CaseManagementError("Household case not found.");
    }

    return managedCase;
  }

  private requireNeed(
    managedCase: ManagedHouseholdCase,
    needId: string
  ): CaseManagementNeed {
    const need = managedCase.needs.find(
      (candidate) => candidate.needId === needId
    );

    if (!need) {
      throw new CaseManagementError("Household need not found.");
    }

    return need;
  }

  private updateCase(
    managedCase: ManagedHouseholdCase,
    changes: Partial<ManagedHouseholdCase>
  ): ManagedHouseholdCase {
    Object.assign(managedCase, changes);
    this.touch(managedCase);
    return managedCase;
  }

  private touch(managedCase: ManagedHouseholdCase): void {
    managedCase.updatedAt = this.clock().toISOString();
    managedCase.version += 1;
  }

  private addMilestoneInternal(
    managedCase: ManagedHouseholdCase,
    type: CaseMilestoneType,
    label: string,
    actorId: string,
    note?: string
  ): CaseMilestone {
    const milestone: CaseMilestone = {
      milestoneId: this.createId(),
      type,
      label: this.validateText(label, "Milestone label"),
      occurredAt: this.clock().toISOString(),
      actorId,
      note: note
        ? this.validateText(note, "Milestone note")
        : undefined
    };

    managedCase.milestones.push(milestone);
    return milestone;
  }

  private recordEvent(
    caseId: string,
    eventType: CaseManagementEvent["eventType"],
    actorId: string,
    details?: Record<string, string>
  ): void {
    this.events.push({
      eventId: this.createId(),
      caseId,
      eventType,
      actorId,
      occurredAt: this.clock().toISOString(),
      details: details ? { ...details } : undefined
    });
  }

  private validateText(value: string, field: string): string {
    const cleaned = value?.trim();

    if (!cleaned || cleaned.length > 500) {
      throw new CaseManagementError(
        `${field} must contain between 1 and 500 characters.`
      );
    }

    return cleaned;
  }

  private validatePriority(priority: CasePriority): void {
    if (!["LOW", "NORMAL", "HIGH", "URGENT"].includes(priority)) {
      throw new CaseManagementError("Invalid case priority.");
    }
  }

  private copyCase(
    managedCase: ManagedHouseholdCase
  ): ManagedHouseholdCase {
    return {
      ...managedCase,
      needs: managedCase.needs.map((need) => ({
        ...need,
        linkedReferralIds: [...need.linkedReferralIds]
      })),
      tasks: managedCase.tasks.map((task) => ({ ...task })),
      milestones: managedCase.milestones.map(
        (milestone) => ({ ...milestone })
      ),
      barriers: managedCase.barriers.map(
        (barrier) => ({ ...barrier })
      ),
      linkedReferralIds: [...managedCase.linkedReferralIds]
    };
  }
}
