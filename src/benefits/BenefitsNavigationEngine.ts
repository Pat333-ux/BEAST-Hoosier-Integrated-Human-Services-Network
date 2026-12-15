
/**
 * BEAST System 3.0
 * Benefits Navigation Engine
 *
 * Supports public-benefit information, application preparation,
 * document checklists, deadline tracking, and application follow-up.
 *
 * IMPORTANT:
 * - This engine does not determine legal eligibility.
 * - It does not submit applications to government agencies.
 * - Program rules must be maintained from authoritative sources.
 * - All records are in-memory in this reference implementation.
 * - Never store Social Security numbers, passwords, or document contents here.
 */

export type BenefitCategory =
  | "FOOD"
  | "HEALTHCARE"
  | "CASH_ASSISTANCE"
  | "HOUSING"
  | "CHILDCARE"
  | "ENERGY"
  | "DISABILITY"
  | "EMPLOYMENT"
  | "OTHER";

export type ApplicationPreparationStatus =
  | "NOT_STARTED"
  | "INFORMATION_GATHERING"
  | "DOCUMENTS_PENDING"
  | "READY_FOR_REVIEW"
  | "READY_TO_SUBMIT"
  | "SUBMITTED_BY_APPLICANT"
  | "AGENCY_REVIEW"
  | "ADDITIONAL_INFORMATION_REQUESTED"
  | "APPROVED_BY_AGENCY"
  | "DENIED_BY_AGENCY"
  | "WITHDRAWN"
  | "CLOSED";

export type ChecklistItemStatus =
  | "NOT_STARTED"
  | "IN_PROGRESS"
  | "COMPLETE"
  | "NOT_APPLICABLE";

export type NavigationPriority = "LOW" | "NORMAL" | "HIGH" | "URGENT";

export interface BenefitProgram {
  programId: string;
  name: string;
  category: BenefitCategory;
  administeringAgency: string;
  description: string;
  officialInformationUrl: string;
  officialApplicationUrl?: string;
  serviceArea: string[];
  generalRequirements: string[];
  commonDocuments: BenefitDocumentRequirement[];
  lastVerifiedAt: string;
  sourceName: string;
  informationalDisclaimer: string;
  active: boolean;
}

export interface BenefitDocumentRequirement {
  requirementId: string;
  label: string;
  explanation: string;
  requiredForPreparation: boolean;
}

export interface BenefitProgramDirectory {
  getProgram(programId: string): Promise<BenefitProgram | undefined>;
  listPrograms(serviceArea?: string): Promise<BenefitProgram[]>;
}

export interface BenefitsAuthorizationPort {
  can(
    actorId: string,
    action:
      | "VIEW_PROGRAMS"
      | "CREATE_NAVIGATION"
      | "UPDATE_NAVIGATION"
      | "RECORD_APPLICANT_SUBMISSION"
      | "CLOSE_NAVIGATION"
  ): Promise<boolean>;
}

export interface BenefitChecklistItem {
  itemId: string;
  requirementId: string;
  label: string;
  explanation: string;
  status: ChecklistItemStatus;
  applicantNote?: string;
  updatedAt: string;
}

export interface BenefitApplicationMilestone {
  milestoneId: string;
  type:
    | "NAVIGATION_CREATED"
    | "CHECKLIST_UPDATED"
    | "APPLICANT_REVIEWED"
    | "APPLICANT_SUBMITTED"
    | "AGENCY_STATUS_REPORTED"
    | "DEADLINE_RECORDED"
    | "FOLLOW_UP_RECORDED"
    | "NAVIGATION_CLOSED";
  label: string;
  occurredAt: string;
  actorId: string;
  note?: string;
}

export interface BenefitNavigationRecord {
  navigationId: string;
  householdReference: string;
  programId: string;
  programName: string;
  category: BenefitCategory;
  serviceArea: string;
  status: ApplicationPreparationStatus;
  priority: NavigationPriority;
  createdAt: string;
  updatedAt: string;
  nextDeadlineAt?: string;
  nextFollowUpAt?: string;
  checklist: BenefitChecklistItem[];
  milestones: BenefitApplicationMilestone[];
  applicantReportedAgencyStatus?: string;
  applicantSubmissionDate?: string;
  assignedNavigatorId?: string;
  version: number;
}

export interface CreateBenefitNavigationRequest {
  householdReference: string;
  programId: string;
  serviceArea: string;
  priority: NavigationPriority;
  actorId: string;
}

export interface UpdateChecklistRequest {
  navigationId: string;
  itemId: string;
  status: ChecklistItemStatus;
  actorId: string;
  applicantNote?: string;
}

export interface RecordAgencyStatusRequest {
  navigationId: string;
  actorId: string;
  reportedStatus: string;
  reportedDate: string;
  nextDeadlineAt?: string;
  nextFollowUpAt?: string;
}

export interface BenefitsNavigationDependencies {
  directory: BenefitProgramDirectory;
  authorization: BenefitsAuthorizationPort;
  clock?: () => Date;
  createId?: () => string;
  maximumProgramInformationAgeDays?: number;
}

export interface BenefitsNavigationSummary {
  total: number;
  preparationInProgress: number;
  documentsPending: number;
  readyForReview: number;
  readyToSubmit: number;
  applicantReportedSubmitted: number;
  agencyReviewReported: number;
  additionalInformationRequested: number;
  agencyApprovedReported: number;
  agencyDeniedReported: number;
  overdueFollowUps: number;
}

export class BenefitsNavigationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BenefitsNavigationError";
  }
}

export class BenefitsNavigationEngine {
  private readonly records = new Map<
    string,
    BenefitNavigationRecord
  >();

  private readonly clock: () => Date;
  private readonly createId: () => string;
  private readonly maximumInformationAgeDays: number;

  constructor(
    private readonly dependencies: BenefitsNavigationDependencies
  ) {
    this.clock = dependencies.clock ?? (() => new Date());
    this.createId =
      dependencies.createId ??
      (() => crypto.randomUUID());

    this.maximumInformationAgeDays =
      dependencies.maximumProgramInformationAgeDays ?? 90;

    if (
      !Number.isInteger(this.maximumInformationAgeDays) ||
      this.maximumInformationAgeDays < 1
    ) {
      throw new BenefitsNavigationError(
        "Maximum information age must be a positive integer."
      );
    }
  }

  /**
   * Returns active program information for navigation.
   * Program descriptions are informational and must not be interpreted
   * as an eligibility determination.
   */
  async listPrograms(
    actorId: string,
    serviceArea?: string
  ): Promise<BenefitProgram[]> {
    await this.requirePermission(actorId, "VIEW_PROGRAMS");

    const programs = await this.dependencies.directory.listPrograms(
      serviceArea
    );

    return programs
      .filter((program) => program.active)
      .map((program) => this.copyProgram(program));
  }

  /**
   * Creates a navigation record and initializes a checklist from
   * the program's current catalog requirements.
   */
  async createNavigation(
    request: CreateBenefitNavigationRequest
  ): Promise<BenefitNavigationRecord> {
    await this.requirePermission(
      request.actorId,
      "CREATE_NAVIGATION"
    );

    const householdReference = this.validateText(
      request.householdReference,
      "Household reference"
    );

    const serviceArea = this.validateText(
      request.serviceArea,
      "Service area"
    );

    this.validatePriority(request.priority);

    const program = await this.dependencies.directory.getProgram(
      request.programId
    );

    if (!program || !program.active) {
      throw new BenefitsNavigationError(
        "The requested program is unavailable in the program directory."
      );
    }

    this.validateProgram(program);

    if (
      program.serviceArea.length > 0 &&
      !program.serviceArea.includes(serviceArea)
    ) {
      throw new BenefitsNavigationError(
        "The program directory does not list the requested service area."
      );
    }

    const now = this.clock().toISOString();
    const navigationId = this.createId();

    if (this.records.has(navigationId)) {
      throw new BenefitsNavigationError(
        "Generated navigation identifier already exists."
      );
    }

    const checklist = program.commonDocuments.map((requirement) => ({
      itemId: this.createId(),
      requirementId: requirement.requirementId,
      label: requirement.label,
      explanation: requirement.explanation,
      status: "NOT_STARTED" as ChecklistItemStatus,
      updatedAt: now
    }));

    const record: BenefitNavigationRecord = {
      navigationId,
      householdReference,
      programId: program.programId,
      programName: program.name,
      category: program.category,
      serviceArea,
      status: "NOT_STARTED",
      priority: request.priority,
      createdAt: now,
      updatedAt: now,
      checklist,
      milestones: [],
      version: 1
    };

    this.records.set(navigationId, record);

    this.addMilestone(
      record,
      "NAVIGATION_CREATED",
      "Benefits navigation record created",
      request.actorId
    );

    return this.copyRecord(record);
  }

  /**
   * Updates one document-preparation checklist item.
   * A checklist is a preparation aid, not proof that an agency has
   * received or accepted a document.
   */
  async updateChecklistItem(
    request: UpdateChecklistRequest
  ): Promise<BenefitNavigationRecord> {
    await this.requirePermission(
      request.actorId,
      "UPDATE_NAVIGATION"
    );

    this.validateChecklistStatus(request.status);

    const record = this.requireRecord(request.navigationId);
    this.requireOpen(record);

    const item = record.checklist.find(
      (candidate) => candidate.itemId === request.itemId
    );

    if (!item) {
      throw new BenefitsNavigationError(
        "Checklist item was not found."
      );
    }

    item.status = request.status;
    item.updatedAt = this.clock().toISOString();

    if (request.applicantNote !== undefined) {
      item.applicantNote = this.validateText(
        request.applicantNote,
        "Applicant note"
      );
    }

    this.touch(record);

    this.addMilestone(
      record,
      "CHECKLIST_UPDATED",
      `Checklist item updated: ${item.label}`,
      request.actorId
    );

    this.recalculatePreparationStatus(record);

    return this.copyRecord(record);
  }

  /**
   * Assigns a navigator responsible for helping the applicant.
   */
  async assignNavigator(
    navigationId: string,
    navigatorId: string,
    actorId: string
  ): Promise<BenefitNavigationRecord> {
    await this.requirePermission(actorId, "UPDATE_NAVIGATION");

    const record = this.requireRecord(navigationId);
    this.requireOpen(record);

    record.assignedNavigatorId = this.validateText(
      navigatorId,
      "Navigator identifier"
    );

    this.touch(record);

    return this.copyRecord(record);
  }

  /**
   * Records that an applicant or authorized representative has reviewed
   * the preparation checklist. This is not an agency submission.
   */
  async markReadyForApplicantReview(
    navigationId: string,
    actorId: string
  ): Promise<BenefitNavigationRecord> {
    await this.requirePermission(actorId, "UPDATE_NAVIGATION");

    const record = this.requireRecord(navigationId);
    this.requireOpen(record);

    const incomplete = record.checklist.filter(
      (item) =>
        item.status !== "COMPLETE" &&
        item.status !== "NOT_APPLICABLE"
    );

    if (incomplete.length > 0) {
      throw new BenefitsNavigationError(
        "Complete or mark not applicable all checklist items before review."
      );
    }

    record.status = "READY_FOR_REVIEW";
    this.touch(record);

    this.addMilestone(
      record,
      "APPLICANT_REVIEWED",
      "Preparation checklist ready for applicant review",
      actorId
    );

    return this.copyRecord(record);
  }

  /**
   * Records that the applicant has reviewed the prepared information.
   * The applicant remains responsible for deciding whether to submit.
   */
  async markReadyToSubmit(
    navigationId: string,
    actorId: string
  ): Promise<BenefitNavigationRecord> {
    await this.requirePermission(actorId, "UPDATE_NAVIGATION");

    const record = this.requireRecord(navigationId);
    this.requireOpen(record);

    if (record.status !== "READY_FOR_REVIEW") {
      throw new BenefitsNavigationError(
        "Applicant review must be recorded before marking ready to submit."
      );
    }

    record.status = "READY_TO_SUBMIT";
    this.touch(record);

    return this.copyRecord(record);
  }

  /**
   * Records applicant-reported submission.
   * This method does not submit anything to a government agency.
   */
  async recordApplicantSubmission(
    navigationId: string,
    actorId: string,
    submissionDate: string
  ): Promise<BenefitNavigationRecord> {
    await this.requirePermission(
      actorId,
      "RECORD_APPLICANT_SUBMISSION"
    );

    const record = this.requireRecord(navigationId);
    this.requireOpen(record);

    if (record.status !== "READY_TO_SUBMIT") {
      throw new BenefitsNavigationError(
        "The record must be marked ready to submit first."
      );
    }

    const date = new Date(submissionDate);

    if (Number.isNaN(date.getTime())) {
      throw new BenefitsNavigationError(
        "A valid applicant submission date is required."
      );
    }

    record.status = "SUBMITTED_BY_APPLICANT";
    record.applicantSubmissionDate = date.toISOString();

    this.touch(record);

    this.addMilestone(
      record,
      "APPLICANT_SUBMITTED",
      "Applicant reported that an application was submitted",
      actorId
    );

    return this.copyRecord(record);
  }

  /**
   * Records a status reported by the applicant or authorized representative.
   * It does not independently verify the agency's decision.
   */
  async recordAgencyReportedStatus(
    request: RecordAgencyStatusRequest
  ): Promise<BenefitNavigationRecord> {
    await this.requirePermission(
      request.actorId,
      "UPDATE_NAVIGATION"
    );

    const record = this.requireRecord(request.navigationId);
    this.requireOpen(record);

    if (
      record.status !== "SUBMITTED_BY_APPLICANT" &&
      record.status !== "AGENCY_REVIEW" &&
      record.status !== "ADDITIONAL_INFORMATION_REQUESTED"
    ) {
      throw new BenefitsNavigationError(
        "An applicant-reported submission must be recorded first."
      );
    }

    const reportedStatus = this.validateText(
      request.reportedStatus,
      "Reported agency status"
    );

    const reportedDate = new Date(request.reportedDate);

    if (Number.isNaN(reportedDate.getTime())) {
      throw new BenefitsNavigationError(
        "A valid reported status date is required."
      );
    }

    record.applicantReportedAgencyStatus = reportedStatus;

    if (request.nextDeadlineAt) {
      record.nextDeadlineAt = this.parseDate(
        request.nextDeadlineAt,
        "Next deadline"
      );
    }

    if (request.nextFollowUpAt) {
      record.nextFollowUpAt = this.parseDate(
        request.nextFollowUpAt,
        "Next follow-up"
      );
    }

    const normalized = reportedStatus.toUpperCase();

    if (normalized.includes("APPROVED")) {
      record.status = "APPROVED_BY_AGENCY";
    } else if (
      normalized.includes("DENIED") ||
      normalized.includes("REJECTED")
    ) {
      record.status = "DENIED_BY_AGENCY";
    } else if (
      normalized.includes("ADDITIONAL") ||
      normalized.includes("MORE INFORMATION")
    ) {
      record.status = "ADDITIONAL_INFORMATION_REQUESTED";
    } else {
      record.status = "AGENCY_REVIEW";
    }

    this.touch(record);

    this.addMilestone(
      record,
      "AGENCY_STATUS_REPORTED",
      "Agency status reported by applicant or representative",
      request.actorId,
      `Reported date: ${reportedDate.toISOString()}`
    );

    return this.copyRecord(record);
  }

  /**
   * Records a follow-up date for an outstanding application.
   */
  async scheduleFollowUp(
    navigationId: string,
    followUpAt: string,
    actorId: string
  ): Promise<BenefitNavigationRecord> {
    await this.requirePermission(actorId, "UPDATE_NAVIGATION");

    const record = this.requireRecord(navigationId);
    this.requireOpen(record);

    record.nextFollowUpAt = this.parseDate(
      followUpAt,
      "Follow-up date"
    );

    this.touch(record);

    this.addMilestone(
      record,
      "FOLLOW_UP_RECORDED",
      "Application follow-up scheduled",
      actorId
    );

    return this.copyRecord(record);
  }

  /**
   * Records a deadline supplied by an authoritative program notice
   * or applicant-provided communication.
   */
  async recordDeadline(
    navigationId: string,
    deadlineAt: string,
    actorId: string
  ): Promise<BenefitNavigationRecord> {
    await this.requirePermission(actorId, "UPDATE_NAVIGATION");

    const record = this.requireRecord(navigationId);
    this.requireOpen(record);

    record.nextDeadlineAt = this.parseDate(
      deadlineAt,
      "Application deadline"
    );

    this.touch(record);

    this.addMilestone(
      record,
      "DEADLINE_RECORDED",
      "Application deadline recorded",
      actorId
    );

    return this.copyRecord(record);
  }

  /**
   * Closes the navigation record without changing an agency decision.
   */
  async closeNavigation(
    navigationId: string,
    actorId: string,
    reason: string
  ): Promise<BenefitNavigationRecord> {
    await this.requirePermission(actorId, "CLOSE_NAVIGATION");

    const record = this.requireRecord(navigationId);

    if (record.status === "CLOSED") {
      throw new BenefitsNavigationError(
        "Navigation record is already closed."
      );
    }

    record.status = "CLOSED";
    this.touch(record);

    this.addMilestone(
      record,
      "NAVIGATION_CLOSED",
      "Benefits navigation record closed",
      actorId,
      this.validateText(reason, "Closure reason")
    );

    return this.copyRecord(record);
  }

  getNavigation(navigationId: string): BenefitNavigationRecord {
    return this.copyRecord(this.requireRecord(navigationId));
  }

  getHouseholdNavigations(
    householdReference: string
  ): BenefitNavigationRecord[] {
    return Array.from(this.records.values())
      .filter(
        (record) => record.householdReference === householdReference
      )
      .map((record) => this.copyRecord(record));
  }

  getOverdueFollowUps(
    asOf: Date = this.clock()
  ): BenefitNavigationRecord[] {
    const now = asOf.getTime();

    return Array.from(this.records.values())
      .filter((record) => {
        if (record.status === "CLOSED") return false;
        if (!record.nextFollowUpAt) return false;

        return new Date(record.nextFollowUpAt).getTime() < now;
      })
      .map((record) => this.copyRecord(record));
  }

  getSummary(
    asOf: Date = this.clock()
  ): BenefitsNavigationSummary {
    const records = Array.from(this.records.values());

    const count = (status: ApplicationPreparationStatus) =>
      records.filter((record) => record.status === status).length;

    return {
      total: records.length,
      preparationInProgress:
        count("INFORMATION_GATHERING"),
      documentsPending:
        count("DOCUMENTS_PENDING"),
      readyForReview:
        count("READY_FOR_REVIEW"),
      readyToSubmit:
        count("READY_TO_SUBMIT"),
      applicantReportedSubmitted:
        count("SUBMITTED_BY_APPLICANT"),
      agencyReviewReported:
        count("AGENCY_REVIEW"),
      additionalInformationRequested:
        count("ADDITIONAL_INFORMATION_REQUESTED"),
      agencyApprovedReported:
        count("APPROVED_BY_AGENCY"),
      agencyDeniedReported:
        count("DENIED_BY_AGENCY"),
      overdueFollowUps: this.getOverdueFollowUps(asOf).length
    };
  }

  getMilestones(
    navigationId: string
  ): BenefitApplicationMilestone[] {
    const record = this.requireRecord(navigationId);

    return record.milestones.map((milestone) => ({
      ...milestone
    }));
  }

  private recalculatePreparationStatus(
    record: BenefitNavigationRecord
  ): void {
    if (
      record.status === "SUBMITTED_BY_APPLICANT" ||
      record.status === "AGENCY_REVIEW" ||
      record.status === "ADDITIONAL_INFORMATION_REQUESTED" ||
      record.status === "APPROVED_BY_AGENCY" ||
      record.status === "DENIED_BY_AGENCY"
    ) {
      return;
    }

    const incomplete = record.checklist.some(
      (item) =>
        item.status !== "COMPLETE" &&
        item.status !== "NOT_APPLICABLE"
    );

    record.status = incomplete
      ? "DOCUMENTS_PENDING"
      : "INFORMATION_GATHERING";
  }

  private validateProgram(program: BenefitProgram): void {
    this.validateText(program.programId, "Program identifier");
    this.validateText(program.name, "Program name");
    this.validateText(program.sourceName, "Program source");

    const reviewedAt = new Date(program.lastVerifiedAt);

    if (Number.isNaN(reviewedAt.getTime())) {
      throw new BenefitsNavigationError(
        "Program information has an invalid verification date."
      );
    }

    const ageDays =
      (this.clock().getTime() - reviewedAt.getTime()) /
      (1000 * 60 * 60 * 24);

    if (
      ageDays > this.maximumInformationAgeDays ||
      ageDays < -1
    ) {
      throw new BenefitsNavigationError(
        "Program information is stale or has an invalid future verification date."
      );
    }

    this.validateUrl(program.officialInformationUrl);

    if (program.officialApplicationUrl) {
      this.validateUrl(program.officialApplicationUrl);
    }
  }

  private validateUrl(value: string): void {
    try {
      const url = new URL(value);

      if (url.protocol !== "https:") {
        throw new Error("HTTPS required");
      }
    } catch {
      throw new BenefitsNavigationError(
        "Program URLs must be valid HTTPS addresses."
      );
    }
  }

  private async requirePermission(
    actorId: string,
    action:
      | "VIEW_PROGRAMS"
      | "CREATE_NAVIGATION"
      | "UPDATE_NAVIGATION"
      | "RECORD_APPLICANT_SUBMISSION"
      | "CLOSE_NAVIGATION"
  ): Promise<void> {
    this.validateText(actorId, "Actor identifier");

    const allowed = await this.dependencies.authorization.can(
      actorId,
      action
    );

    if (!allowed) {
      throw new BenefitsNavigationError(
        `Actor is not authorized to perform ${action}.`
      );
    }
  }

  private requireRecord(
    navigationId: string
  ): BenefitNavigationRecord {
    const record = this.records.get(navigationId);

    if (!record) {
      throw new BenefitsNavigationError(
        "Benefits navigation record not found."
      );
    }

    return record;
  }

  private requireOpen(record: BenefitNavigationRecord): void {
    if (record.status === "CLOSED") {
      throw new BenefitsNavigationError(
        "This navigation record is closed."
      );
    }
  }

  private addMilestone(
    record: BenefitNavigationRecord,
    type: BenefitApplicationMilestone["type"],
    label: string,
    actorId: string,
    note?: string
  ): void {
    record.milestones.push({
      milestoneId: this.createId(),
      type,
      label,
      occurredAt: this.clock().toISOString(),
      actorId,
      note
    });
  }

  private touch(record: BenefitNavigationRecord): void {
    record.updatedAt = this.clock().toISOString();
    record.version += 1;
  }

  private parseDate(value: string, field: string): string {
    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      throw new BenefitsNavigationError(
        `${field} must be a valid date.`
      );
    }

    return date.toISOString();
  }

  private validateText(value: string, field: string): string {
    const cleaned = value?.trim();

    if (!cleaned || cleaned.length > 500) {
      throw new BenefitsNavigationError(
        `${field} must contain between 1 and 500 characters.`
      );
    }

    return cleaned;
  }

  private validatePriority(priority: NavigationPriority): void {
    if (!["LOW", "NORMAL", "HIGH", "URGENT"].includes(priority)) {
      throw new BenefitsNavigationError(
        "Invalid navigation priority."
      );
    }
  }

  private validateChecklistStatus(
    status: ChecklistItemStatus
  ): void {
    if (
      !["NOT_STARTED", "IN_PROGRESS", "COMPLETE", "NOT_APPLICABLE"]
        .includes(status)
    ) {
      throw new BenefitsNavigationError(
        "Invalid checklist status."
      );
    }
  }

  private copyProgram(program: BenefitProgram): BenefitProgram {
    return {
      ...program,
      serviceArea: [...program.serviceArea],
      generalRequirements: [...program.generalRequirements],
      commonDocuments: program.commonDocuments.map(
        (item) => ({ ...item })
      )
    };
  }

  private copyRecord(
    record: BenefitNavigationRecord
  ): BenefitNavigationRecord {
    return {
      ...record,
      checklist: record.checklist.map((item) => ({ ...item })),
      milestones: record.milestones.map(
        (milestone) => ({ ...milestone })
      )
    };
  }
}
