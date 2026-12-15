
/**
 * BEAST 3.0
 * Hoosier Integrated Human Services Network
 *
 * FILE 3:
 * HouseholdNeedsAssessmentEngine.ts
 *
 * PURPOSE:
 * Comprehensive household needs assessment.
 *
 * CAPABILITIES:
 * - Multi-domain household assessment
 * - Individual and family needs identification
 * - Urgency classification
 * - Household vulnerability indicators
 * - Service gap identification
 * - Assessment history
 * - Human review recommendations
 *
 * SAFEGUARDS:
 * - No automated government eligibility decisions.
 * - No automatic denial of services.
 * - No discriminatory profiling.
 * - Human review for consequential decisions.
 * - Assessment results are recommendations,
 *   not clinical or legal determinations.
 */

export type AssessmentDomain =
  | "BENEFITS"
  | "HEALTHCARE"
  | "HOUSING"
  | "FOOD_SECURITY"
  | "FAMILY_SUPPORT"
  | "EMPLOYMENT"
  | "TRANSPORTATION"
  | "CHILDCARE"
  | "EMERGENCY_ASSISTANCE"
  | "FINANCIAL_STABILITY";

export type NeedSeverity =
  | "CRITICAL"
  | "HIGH"
  | "MODERATE"
  | "LOW";

export type AssessmentStatus =
  | "DRAFT"
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "REVIEWED"
  | "CLOSED";

export interface HouseholdProfile {
  householdId: string;
  householdSize: number;
  county: string;
  state: string;
  householdMembers: {
    memberId: string;
    relationship: string;
    dependent: boolean;
  }[];
}

export interface AssessmentResponse {
  questionId: string;
  domain: AssessmentDomain;
  response: string;
  answeredAt: string;
}

export interface IdentifiedNeed {
  needId: string;
  domain: AssessmentDomain;
  description: string;
  severity: NeedSeverity;
  immediateAttention: boolean;
  recommendedActions: string[];
  identifiedAt: string;
}

export interface ServiceGap {
  gapId: string;
  domain: AssessmentDomain;
  description: string;
  impact: string;
  recommendedFollowUp: string;
}

export interface AssessmentReview {
  reviewId: string;
  reviewerId: string;
  decision: "APPROVED" | "REVISION_REQUIRED";
  comments: string;
  reviewedAt: string;
}

export interface HouseholdAssessment {
  assessmentId: string;
  household: HouseholdProfile;
  responses: AssessmentResponse[];
  identifiedNeeds: IdentifiedNeed[];
  serviceGaps: ServiceGap[];
  status: AssessmentStatus;
  reviews: AssessmentReview[];
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface AssessmentSubmission {
  household: HouseholdProfile;
  responses: Omit<AssessmentResponse, "answeredAt">[];
  submittedBy: string;
}

export interface AssessmentDependencies {
  createId(): string;
  now(): string;
}

const VALID_DOMAINS: AssessmentDomain[] = [
  "BENEFITS",
  "HEALTHCARE",
  "HOUSING",
  "FOOD_SECURITY",
  "FAMILY_SUPPORT",
  "EMPLOYMENT",
  "TRANSPORTATION",
  "CHILDCARE",
  "EMERGENCY_ASSISTANCE",
  "FINANCIAL_STABILITY",
];

export class HouseholdNeedsAssessmentEngine {
  private assessments = new Map<
    string,
    HouseholdAssessment
  >();

  constructor(
    private readonly dependencies: AssessmentDependencies
  ) {}

  /**
   * Submit a comprehensive household assessment.
   */
  submitAssessment(
    submission: AssessmentSubmission
  ): HouseholdAssessment {
    this.validateSubmission(submission);

    const now = this.dependencies.now();

    const responses: AssessmentResponse[] =
      submission.responses.map(response => ({
        ...response,
        answeredAt: now,
      }));

    const identifiedNeeds = responses.flatMap(
      response => this.evaluateResponse(response)
    );

    const assessment: HouseholdAssessment = {
      assessmentId: this.dependencies.createId(),

      household: structuredClone(submission.household),

      responses,

      identifiedNeeds,

      serviceGaps: this.identifyServiceGaps(
        responses,
        identifiedNeeds
      ),

      status: "SUBMITTED",

      reviews: [],

      createdAt: now,
      updatedAt: now,

      version: 1,
    };

    this.assessments.set(
      assessment.assessmentId,
      assessment
    );

    return this.getAssessment(assessment.assessmentId);
  }

  /**
   * Validate assessment data.
   */
  private validateSubmission(
    submission: AssessmentSubmission
  ): void {
    const household = submission.household;

    if (
      !household.householdId ||
      !household.state ||
      !household.county ||
      !household.householdSize ||
      !Number.isInteger(household.householdSize) ||
      household.householdSize < 1
    ) {
      throw new Error("Valid household profile required.");
    }

    if (
      household.householdMembers.length !==
      household.householdSize
    ) {
      throw new Error(
        "Household member count must match household size."
      );
    }

    if (!submission.submittedBy) {
      throw new Error("Submitting actor is required.");
    }

    if (!submission.responses.length) {
      throw new Error("Assessment responses are required.");
    }

    for (const response of submission.responses) {
      if (
        !VALID_DOMAINS.includes(response.domain) ||
        !response.questionId ||
        !response.response?.trim()
      ) {
        throw new Error("Invalid assessment response.");
      }
    }
  }

  /**
   * Convert a response into an identified need.
   *
   * This is an initial rules-based framework.
   * Production deployment requires domain-specific
   * validated assessment rules.
   */
  private evaluateResponse(
    response: AssessmentResponse
  ): IdentifiedNeed[] {
    const value = response.response.trim().toLowerCase();

    const rules: Record<
      AssessmentDomain,
      {
        keywords: string[];
        severity: NeedSeverity;
        description: string;
        actions: string[];
      }
    > = {
      BENEFITS: {
        keywords: [
          "no coverage",
          "denied",
          "application pending",
          "need assistance",
        ],
        severity: "HIGH",
        description: "Potential public-benefits navigation need.",
        actions: [
          "Review available public-benefit programs.",
          "Identify application assistance resources.",
          "Check for outstanding documentation requirements.",
        ],
      },

      HEALTHCARE: {
        keywords: [
          "cannot access care",
          "no insurance",
          "uninsured",
          "cannot afford medication",
        ],
        severity: "HIGH",
        description: "Potential healthcare access barrier.",
        actions: [
          "Identify available healthcare providers.",
          "Review coverage navigation resources.",
          "Coordinate appropriate care referrals.",
        ],
      },

      HOUSING: {
        keywords: [
          "homeless",
          "eviction",
          "no housing",
          "unsafe housing",
        ],
        severity: "CRITICAL",
        description: "Potential housing instability.",
        actions: [
          "Prioritize housing-resource assessment.",
          "Identify emergency shelter resources.",
          "Connect with housing stabilization providers.",
        ],
      },

      FOOD_SECURITY: {
        keywords: [
          "no food",
          "hungry",
          "food shortage",
          "cannot afford food",
        ],
        severity: "HIGH",
        description: "Potential household food insecurity.",
        actions: [
          "Identify emergency food resources.",
          "Connect with community food providers.",
          "Review food assistance navigation options.",
        ],
      },

      FAMILY_SUPPORT: {
        keywords: [
          "caregiver overwhelmed",
          "family crisis",
          "lack of childcare",
          "family separation",
        ],
        severity: "HIGH",
        description: "Potential family support need.",
        actions: [
          "Identify family support organizations.",
          "Assess caregiver assistance needs.",
          "Coordinate appropriate family services.",
        ],
      },

      EMPLOYMENT: {
        keywords: [
          "unemployed",
          "lost job",
          "cannot find work",
          "need training",
        ],
        severity: "MODERATE",
        description: "Potential employment support need.",
        actions: [
          "Identify workforce development programs.",
          "Review job placement resources.",
          "Connect with employment assistance.",
        ],
      },

      TRANSPORTATION: {
        keywords: [
          "no transportation",
          "cannot get to appointments",
          "no vehicle",
        ],
        severity: "MODERATE",
        description: "Potential transportation barrier.",
        actions: [
          "Identify transportation assistance.",
          "Review available community transit.",
          "Coordinate transportation referrals.",
        ],
      },

      CHILDCARE: {
        keywords: [
          "cannot afford childcare",
          "no childcare",
          "childcare unavailable",
        ],
        severity: "HIGH",
        description: "Potential childcare access barrier.",
        actions: [
          "Identify childcare assistance programs.",
          "Review local childcare availability.",
          "Coordinate appropriate referrals.",
        ],
      },

      EMERGENCY_ASSISTANCE: {
        keywords: [
          "immediate danger",
          "emergency",
          "crisis",
          "unsafe",
        ],
        severity: "CRITICAL",
        description: "Potential immediate assistance requirement.",
        actions: [
          "Conduct immediate human review.",
          "Determine whether emergency services are needed.",
          "Coordinate appropriate crisis resources.",
        ],
      },

      FINANCIAL_STABILITY: {
        keywords: [
          "cannot pay bills",
          "behind on rent",
          "utilities disconnected",
          "financial hardship",
        ],
        severity: "HIGH",
        description: "Potential financial stability barrier.",
        actions: [
          "Identify emergency financial assistance.",
          "Review utility and housing support resources.",
          "Connect with financial counseling resources.",
        ],
      },
    };

    const rule = rules[response.domain];

    if (!rule.keywords.some(keyword => value.includes(keyword))) {
      return [];
    }

    return [{
      needId: this.dependencies.createId(),
      domain: response.domain,
      description: rule.description,
      severity: rule.severity,
      immediateAttention:
        rule.severity === "CRITICAL",
      recommendedActions: [...rule.actions],
      identifiedAt: this.dependencies.now(),
    }];
  }

  /**
   * Identify domains where additional
   * assessment or service coordination may be needed.
   */
  private identifyServiceGaps(
    responses: AssessmentResponse[],
    needs: IdentifiedNeed[]
  ): ServiceGap[] {
    const coveredDomains = new Set(
      responses.map(response => response.domain)
    );

    const identifiedDomains = new Set(
      needs.map(need => need.domain)
    );

    const gaps: ServiceGap[] = [];

    for (const domain of VALID_DOMAINS) {
      if (
        !coveredDomains.has(domain) &&
        identifiedDomains.size > 0
      ) {
        gaps.push({
          gapId: this.dependencies.createId(),
          domain,
          description:
            "This service domain has not yet been assessed.",
          impact:
            "Potential household needs may remain unidentified.",
          recommendedFollowUp:
            "Offer the household an opportunity to complete this assessment domain.",
        });
      }
    }

    for (const domain of identifiedDomains) {
      if (!coveredDomains.has(domain)) {
        gaps.push({
          gapId: this.dependencies.createId(),
          domain,
          description: "Identified need requires further assessment.",
          impact: "Additional information is required.",
          recommendedFollowUp: "Arrange human follow-up.",
        });
      }
    }

    return gaps;
  }

  /**
   * Place an assessment into human review.
   */
  submitForReview(
    assessmentId: string,
    actorId: string
  ): HouseholdAssessment {
    const assessment = this.requireAssessment(assessmentId);

    if (assessment.status !== "SUBMITTED") {
      throw new Error("Assessment is not ready for review.");
    }

    assessment.status = "UNDER_REVIEW";

    this.updateAssessment(assessment, actorId);

    return this.getAssessment(assessmentId);
  }

  /**
   * Record a human review.
   */
  reviewAssessment(
    assessmentId: string,
    reviewerId: string,
    decision: "APPROVED" | "REVISION_REQUIRED",
    comments: string
  ): HouseholdAssessment {
    if (!reviewerId || !comments.trim()) {
      throw new Error("Reviewer and review comments required.");
    }

    const assessment = this.requireAssessment(assessmentId);

    if (assessment.status !== "UNDER_REVIEW") {
      throw new Error("Assessment must be under review.");
    }

    assessment.reviews.push({
      reviewId: this.dependencies.createId(),
      reviewerId,
      decision,
      comments,
      reviewedAt: this.dependencies.now(),
    });

    assessment.status =
      decision === "APPROVED" ? "REVIEWED" : "DRAFT";

    this.updateAssessment(assessment, reviewerId);

    return this.getAssessment(assessmentId);
  }

  /**
   * Retrieve assessment information.
   */
  getAssessment(
    assessmentId: string
  ): HouseholdAssessment {
    return structuredClone(
      this.requireAssessment(assessmentId)
    );
  }

  /**
   * Produce a household needs summary.
   */
  getNeedsSummary(assessmentId: string) {
    const assessment = this.requireAssessment(assessmentId);

    const counts: Record<NeedSeverity, number> = {
      CRITICAL: 0,
      HIGH: 0,
      MODERATE: 0,
      LOW: 0,
    };

    for (const need of assessment.identifiedNeeds) {
      counts[need.severity]++;
    }

    return {
      assessmentId,
      householdId: assessment.household.householdId,
      totalIdentifiedNeeds: assessment.identifiedNeeds.length,
      severityCounts: counts,
      immediateAttentionRequired:
        assessment.identifiedNeeds.some(
          need => need.immediateAttention
        ),
      outstandingServiceGaps: assessment.serviceGaps.length,
      status: assessment.status,
    };
  }

  private updateAssessment(
    assessment: HouseholdAssessment,
    actorId: string
  ): void {
    if (!actorId) {
      throw new Error("Authorized actor required.");
    }

    assessment.version++;
    assessment.updatedAt = this.dependencies.now();
  }

  private requireAssessment(
    assessmentId: string
  ): HouseholdAssessment {
    const assessment = this.assessments.get(assessmentId);

    if (!assessment) {
      throw new Error("Household assessment not found.");
    }

    return assessment;
  }
}
