
/**
 * BEAST Hoosier Integrated Human Services Network
 * File: src/api/HumanServicesNetworkAPI.ts
 *
 * Application-facing API façade for the integrated human-services network.
 *
 * This layer:
 * - Authenticates requests through an injected identity provider.
 * - Authorizes access through an injected policy service.
 * - Validates request envelopes.
 * - Routes operations to domain engines through explicit ports.
 * - Returns consistent success and error responses.
 *
 * This is a framework-independent application layer, not a deployed
 * HTTP server. Connect it to a production HTTP framework and secure
 * infrastructure before handling real household information.
 */

export type NetworkDomain =
  | "HOUSEHOLD_CASE"
  | "PROVIDER_NETWORK"
  | "NEEDS_ASSESSMENT"
  | "REFERRAL"
  | "BENEFITS_NAVIGATION"
  | "SERVICE_CONTINUITY"
  | "CONSENT_PRIVACY";

export type NetworkOperation =
  | "CREATE_HOUSEHOLD_CASE"
  | "GET_HOUSEHOLD_CASE"
  | "REGISTER_PROVIDER"
  | "FIND_PROVIDERS"
  | "CREATE_ASSESSMENT"
  | "GET_ASSESSMENT"
  | "CREATE_REFERRAL"
  | "UPDATE_REFERRAL"
  | "CREATE_BENEFITS_NAVIGATION"
  | "UPDATE_BENEFITS_NAVIGATION"
  | "CREATE_CONTINUITY_PLAN"
  | "GET_CONTINUITY_PLAN"
  | "GRANT_CONSENT"
  | "WITHDRAW_CONSENT"
  | "CHECK_DISCLOSURE";

export interface NetworkPrincipal {
  actorId: string;
  organizationId: string;
  roles: string[];
  authenticated: true;
}

export interface NetworkRequestContext {
  requestId: string;
  principal: NetworkPrincipal;
  receivedAt: string;
  correlationId?: string;
}

export interface NetworkRequest<T> {
  requestId: string;
  correlationId?: string;
  payload: T;
}

export interface NetworkResponse<T> {
  success: boolean;
  requestId: string;
  correlationId?: string;
  timestamp: string;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}

export interface NetworkAuthenticationPort {
  authenticate(input: {
    credential: string;
  }): Promise<NetworkPrincipal | null>;
}

export interface NetworkAuthorizationPort {
  authorize(input: {
    principal: NetworkPrincipal;
    domain: NetworkDomain;
    operation: NetworkOperation;
    householdId?: string;
    resourceId?: string;
  }): Promise<boolean>;
}

/**
 * Domain engines are connected through this explicit contract.
 *
 * Each adapter should translate the generic operation into the
 * corresponding engine method and enforce its own domain invariants.
 */
export interface NetworkDomainPort {
  execute<TInput, TOutput>(input: {
    operation: NetworkOperation;
    payload: TInput;
    context: NetworkRequestContext;
  }): Promise<TOutput>;
}

export interface HumanServicesNetworkDependencies {
  authentication: NetworkAuthenticationPort;
  authorization: NetworkAuthorizationPort;

  caseManagement: NetworkDomainPort;
  providers: NetworkDomainPort;
  assessments: NetworkDomainPort;
  referrals: NetworkDomainPort;
  benefits: NetworkDomainPort;
  continuity: NetworkDomainPort;
  privacy: NetworkDomainPort;

  now?: () => Date;
  createId?: () => string;
}

export interface CreateHouseholdCaseInput {
  householdId: string;
  primaryContactReference: string;
  serviceArea: string;
  requestedDomains: string[];
}

export interface GetHouseholdCaseInput {
  householdId: string;
}

export interface RegisterProviderInput {
  providerName: string;
  organizationId: string;
  serviceCategories: string[];
  serviceAreas: string[];
  contactReference: string;
}

export interface FindProvidersInput {
  serviceCategory: string;
  serviceArea: string;
}

export interface CreateAssessmentInput {
  householdId: string;
  assessmentAnswers: Record<string, string | number | boolean>;
}

export interface GetAssessmentInput {
  householdId: string;
  assessmentId: string;
}

export interface CreateReferralInput {
  householdId: string;
  assessmentId: string;
  providerId: string;
  serviceCategory: string;
}

export interface UpdateReferralInput {
  householdId: string;
  referralId: string;
  status: string;
  outcomeReference?: string;
}

export interface CreateBenefitsNavigationInput {
  householdId: string;
  programId: string;
}

export interface UpdateBenefitsNavigationInput {
  householdId: string;
  navigationId: string;
  action: string;
  details?: Record<string, string | boolean | number>;
}

export interface CreateContinuityPlanInput {
  householdId: string;
  services: Array<{
    serviceReference: string;
    serviceCategory: string;
    expectedEndDate?: string;
  }>;
}

export interface GetContinuityPlanInput {
  householdId: string;
  planId: string;
}

export interface GrantConsentInput {
  householdId: string;
  subjectId: string;
  recipientOrganizationId: string;
  purpose: string;
  dataCategories: string[];
  expiresAt: string;
  noticeVersion: string;
}

export interface WithdrawConsentInput {
  householdId: string;
  consentId: string;
}

export interface CheckDisclosureInput {
  householdId: string;
  subjectId: string;
  recipientOrganizationId: string;
  purpose: string;
  dataCategory: string;
}

export class HumanServicesNetworkAPIError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "HumanServicesNetworkAPIError";
  }
}

export class HumanServicesNetworkAPI {
  private readonly now: () => Date;
  private readonly createId: () => string;

  constructor(
    private readonly dependencies: HumanServicesNetworkDependencies
  ) {
    this.now = dependencies.now ?? (() => new Date());

    this.createId =
      dependencies.createId ??
      (() =>
        `request_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
  }

  /**
   * Authenticate a credential and create a request context.
   * Credentials must be supplied over a protected transport.
   */
  async authenticateRequest(
    credential: string
  ): Promise<NetworkRequestContext> {
    if (!credential?.trim()) {
      throw new HumanServicesNetworkAPIError(
        "AUTHENTICATION_REQUIRED",
        "A valid authentication credential is required."
      );
    }

    const principal =
      await this.dependencies.authentication.authenticate({
        credential
      });

    if (
      !principal ||
      principal.authenticated !== true ||
      !principal.actorId ||
      !principal.organizationId
    ) {
      throw new HumanServicesNetworkAPIError(
        "AUTHENTICATION_FAILED",
        "The request could not be authenticated."
      );
    }

    return {
      requestId: this.createId(),
      principal,
      receivedAt: this.now().toISOString()
    };
  }

  async createHouseholdCase(
    context: NetworkRequestContext,
    request: NetworkRequest<CreateHouseholdCaseInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "HOUSEHOLD_CASE",
      operation: "CREATE_HOUSEHOLD_CASE",
      householdId: request.payload?.householdId,
      port: this.dependencies.caseManagement
    });
  }

  async getHouseholdCase(
    context: NetworkRequestContext,
    request: NetworkRequest<GetHouseholdCaseInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "HOUSEHOLD_CASE",
      operation: "GET_HOUSEHOLD_CASE",
      householdId: request.payload?.householdId,
      port: this.dependencies.caseManagement
    });
  }

  async registerProvider(
    context: NetworkRequestContext,
    request: NetworkRequest<RegisterProviderInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "PROVIDER_NETWORK",
      operation: "REGISTER_PROVIDER",
      port: this.dependencies.providers
    });
  }

  async findProviders(
    context: NetworkRequestContext,
    request: NetworkRequest<FindProvidersInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "PROVIDER_NETWORK",
      operation: "FIND_PROVIDERS",
      port: this.dependencies.providers
    });
  }

  async createAssessment(
    context: NetworkRequestContext,
    request: NetworkRequest<CreateAssessmentInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "NEEDS_ASSESSMENT",
      operation: "CREATE_ASSESSMENT",
      householdId: request.payload?.householdId,
      port: this.dependencies.assessments
    });
  }

  async getAssessment(
    context: NetworkRequestContext,
    request: NetworkRequest<GetAssessmentInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "NEEDS_ASSESSMENT",
      operation: "GET_ASSESSMENT",
      householdId: request.payload?.householdId,
      port: this.dependencies.assessments
    });
  }

  async createReferral(
    context: NetworkRequestContext,
    request: NetworkRequest<CreateReferralInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "REFERRAL",
      operation: "CREATE_REFERRAL",
      householdId: request.payload?.householdId,
      port: this.dependencies.referrals
    });
  }

  async updateReferral(
    context: NetworkRequestContext,
    request: NetworkRequest<UpdateReferralInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "REFERRAL",
      operation: "UPDATE_REFERRAL",
      householdId: request.payload?.householdId,
      port: this.dependencies.referrals
    });
  }

  async createBenefitsNavigation(
    context: NetworkRequestContext,
    request: NetworkRequest<CreateBenefitsNavigationInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "BENEFITS_NAVIGATION",
      operation: "CREATE_BENEFITS_NAVIGATION",
      householdId: request.payload?.householdId,
      port: this.dependencies.benefits
    });
  }

  async updateBenefitsNavigation(
    context: NetworkRequestContext,
    request: NetworkRequest<UpdateBenefitsNavigationInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "BENEFITS_NAVIGATION",
      operation: "UPDATE_BENEFITS_NAVIGATION",
      householdId: request.payload?.householdId,
      port: this.dependencies.benefits
    });
  }

  async createContinuityPlan(
    context: NetworkRequestContext,
    request: NetworkRequest<CreateContinuityPlanInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "SERVICE_CONTINUITY",
      operation: "CREATE_CONTINUITY_PLAN",
      householdId: request.payload?.householdId,
      port: this.dependencies.continuity
    });
  }

  async getContinuityPlan(
    context: NetworkRequestContext,
    request: NetworkRequest<GetContinuityPlanInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "SERVICE_CONTINUITY",
      operation: "GET_CONTINUITY_PLAN",
      householdId: request.payload?.householdId,
      port: this.dependencies.continuity
    });
  }

  async grantConsent(
    context: NetworkRequestContext,
    request: NetworkRequest<GrantConsentInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "CONSENT_PRIVACY",
      operation: "GRANT_CONSENT",
      householdId: request.payload?.householdId,
      port: this.dependencies.privacy
    });
  }

  async withdrawConsent(
    context: NetworkRequestContext,
    request: NetworkRequest<WithdrawConsentInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "CONSENT_PRIVACY",
      operation: "WITHDRAW_CONSENT",
      householdId: request.payload?.householdId,
      port: this.dependencies.privacy
    });
  }

  async checkDisclosure(
    context: NetworkRequestContext,
    request: NetworkRequest<CheckDisclosureInput>
  ): Promise<NetworkResponse<unknown>> {
    return this.execute({
      context,
      request,
      domain: "CONSENT_PRIVACY",
      operation: "CHECK_DISCLOSURE",
      householdId: request.payload?.householdId,
      port: this.dependencies.privacy
    });
  }

  /**
   * Shared execution boundary for all domain operations.
   */
  private async execute<TInput, TOutput>(input: {
    context: NetworkRequestContext;
    request: NetworkRequest<TInput>;
    domain: NetworkDomain;
    operation: NetworkOperation;
    householdId?: string;
    port: NetworkDomainPort;
  }): Promise<NetworkResponse<TOutput>> {
    const { context, request } = input;

    try {
      this.validateRequest(context, request);

      const allowed =
        await this.dependencies.authorization.authorize({
          principal: context.principal,
          domain: input.domain,
          operation: input.operation,
          householdId: input.householdId
        });

      if (!allowed) {
        throw new HumanServicesNetworkAPIError(
          "ACCESS_DENIED",
          "The authenticated actor is not authorized for this operation."
        );
      }

      const data = await input.port.execute<TInput, TOutput>({
        operation: input.operation,
        payload: request.payload,
        context: {
          ...context,
          correlationId: request.correlationId ?? context.correlationId
        }
      });

      return {
        success: true,
        requestId: request.requestId,
        correlationId: request.correlationId,
        timestamp: this.now().toISOString(),
        data
      };
    } catch (error) {
      const normalized =
        error instanceof HumanServicesNetworkAPIError
          ? error
          : new HumanServicesNetworkAPIError(
              "NETWORK_OPERATION_FAILED",
              "The requested operation could not be completed."
            );

      return {
        success: false,
        requestId: request?.requestId ?? context.requestId,
        correlationId: request?.correlationId,
        timestamp: this.now().toISOString(),
        error: {
          code: normalized.code,
          message: normalized.message
        }
      };
    }
  }

  private validateRequest<T>(
    context: NetworkRequestContext,
    request: NetworkRequest<T>
  ): void {
    if (
      !context?.requestId ||
      !context.principal?.actorId ||
      !context.principal.organizationId ||
      context.principal.authenticated !== true
    ) {
      throw new HumanServicesNetworkAPIError(
        "INVALID_CONTEXT",
        "A valid authenticated request context is required."
      );
    }

    if (
      !request?.requestId ||
      request.requestId !== context.requestId ||
      request.payload === undefined ||
      request.payload === null
    ) {
      throw new HumanServicesNetworkAPIError(
        "INVALID_REQUEST",
        "The request envelope is invalid."
      );
    }
  }
}
