
/**
 * BEAST 3.0
 * Hoosier Integrated Human Services Network
 *
 * FILE 2:
 * ProviderNetworkRegistry.ts
 *
 * PURPOSE:
 * Centralized registry for participating human-service
 * providers and community organizations.
 *
 * CAPABILITIES:
 * - Provider registration
 * - Organization verification
 * - Service categorization
 * - Geographic service coverage
 * - Referral availability
 * - Provider status management
 * - Capability matching
 * - Audit event generation
 *
 * IMPORTANT:
 * Registration does not constitute government approval,
 * professional licensure, or provider accreditation.
 */

export type ProviderCategory =
  | "HEALTHCARE"
  | "HOUSING"
  | "FOOD_ASSISTANCE"
  | "EMPLOYMENT"
  | "CHILDCARE"
  | "TRANSPORTATION"
  | "FAMILY_SERVICES"
  | "EMERGENCY_SERVICES"
  | "BENEFITS_NAVIGATION"
  | "LEGAL_AID"
  | "OTHER";

export type VerificationStatus =
  | "UNVERIFIED"
  | "PENDING_REVIEW"
  | "VERIFIED"
  | "REJECTED"
  | "SUSPENDED";

export type ProviderStatus =
  | "ACTIVE"
  | "INACTIVE"
  | "UNDER_REVIEW"
  | "SUSPENDED";

export interface ProviderContact {
  contactName: string;
  email?: string;
  phone?: string;
  website?: string;
}

export interface ProviderLocation {
  address: string;
  city: string;
  state: string;
  postalCode: string;
  county?: string;
}

export interface ProviderService {
  serviceId: string;
  name: string;
  category: ProviderCategory;
  description: string;
  acceptingReferrals: boolean;
}

export interface ProviderCredentials {
  credentialType: string;
  credentialReference: string;
  issuingAuthority?: string;
  expirationDate?: string;
}

export interface ProviderRecord {
  providerId: string;
  legalName: string;
  displayName: string;
  organizationType: string;

  contact: ProviderContact;
  locations: ProviderLocation[];
  services: ProviderService[];

  credentials: ProviderCredentials[];

  verificationStatus: VerificationStatus;
  providerStatus: ProviderStatus;

  serviceAreas: string[];

  createdAt: string;
  updatedAt: string;

  version: number;
}

export interface ProviderRegistration {
  legalName: string;
  displayName: string;
  organizationType: string;
  contact: ProviderContact;
  locations: ProviderLocation[];
  services: ProviderService[];
  credentials?: ProviderCredentials[];
  serviceAreas: string[];
}

export interface ProviderAuditEvent {
  eventId: string;
  providerId: string;
  action: string;
  actorId: string;
  timestamp: string;
  previousVersion: number;
  resultingVersion: number;
}

export interface RegistryDependencies {
  createId(): string;
  now(): string;
}

export class ProviderNetworkRegistry {
  private providers = new Map<string, ProviderRecord>();

  private auditEvents: ProviderAuditEvent[] = [];

  constructor(
    private readonly dependencies: RegistryDependencies
  ) {}

  /**
   * Register a new organization.
   *
   * New organizations remain unverified until
   * an authorized reviewer completes verification.
   */
  registerProvider(
    request: ProviderRegistration,
    submittedBy: string
  ): ProviderRecord {
    this.validateRegistration(request);

    if (!submittedBy) {
      throw new Error("Submitting actor is required.");
    }

    const now = this.dependencies.now();

    const provider: ProviderRecord = {
      providerId: this.dependencies.createId(),

      legalName: request.legalName.trim(),
      displayName: request.displayName.trim(),
      organizationType: request.organizationType,

      contact: { ...request.contact },

      locations: request.locations.map(
        location => ({ ...location })
      ),

      services: request.services.map(
        service => ({ ...service })
      ),

      credentials: (request.credentials ?? []).map(
        credential => ({ ...credential })
      ),

      verificationStatus: "UNVERIFIED",
      providerStatus: "UNDER_REVIEW",

      serviceAreas: [...new Set(request.serviceAreas)],

      createdAt: now,
      updatedAt: now,

      version: 1,
    };

    this.providers.set(provider.providerId, provider);

    this.recordAudit(
      provider,
      "PROVIDER_REGISTERED",
      submittedBy,
      0
    );

    return this.getProvider(provider.providerId);
  }

  /**
   * Validate basic registration requirements.
   */
  private validateRegistration(
    request: ProviderRegistration
  ): void {
    if (
      !request.legalName?.trim() ||
      !request.displayName?.trim()
    ) {
      throw new Error("Provider identity is required.");
    }

    if (
      !request.organizationType?.trim() ||
      !request.contact?.contactName?.trim()
    ) {
      throw new Error("Organization type and contact are required.");
    }

    if (
      !request.locations?.length ||
      !request.services?.length ||
      !request.serviceAreas?.length
    ) {
      throw new Error(
        "At least one location, service, and service area is required."
      );
    }

    for (const location of request.locations) {
      if (
        !location.address ||
        !location.city ||
        !location.state ||
        !location.postalCode
      ) {
        throw new Error("Complete provider location required.");
      }
    }

    for (const service of request.services) {
      if (
        !service.serviceId ||
        !service.name ||
        !service.description
      ) {
        throw new Error("Complete service information required.");
      }
    }
  }

  /**
   * Submit provider for verification.
   */
  submitForVerification(
    providerId: string,
    actorId: string
  ): ProviderRecord {
    const provider = this.requireProvider(providerId);

    if (provider.verificationStatus === "SUSPENDED") {
      throw new Error("Suspended providers cannot be submitted.");
    }

    provider.verificationStatus = "PENDING_REVIEW";

    this.updateProvider(
      provider,
      "VERIFICATION_SUBMITTED",
      actorId
    );

    return this.getProvider(providerId);
  }

  /**
   * Record an authorized verification decision.
   */
  reviewProvider(
    providerId: string,
    reviewerId: string,
    decision: "VERIFIED" | "REJECTED"
  ): ProviderRecord {
    if (!reviewerId) {
      throw new Error("Authorized reviewer required.");
    }

    const provider = this.requireProvider(providerId);

    if (provider.verificationStatus !== "PENDING_REVIEW") {
      throw new Error("Provider is not awaiting review.");
    }

    provider.verificationStatus = decision;

    provider.providerStatus =
      decision === "VERIFIED" ? "ACTIVE" : "INACTIVE";

    this.updateProvider(
      provider,
      `VERIFICATION_${decision}`,
      reviewerId
    );

    return this.getProvider(providerId);
  }

  /**
   * Search providers by category and service area.
   *
   * Only verified and active providers are returned.
   */
  findProviders(
    category: ProviderCategory,
    serviceArea: string
  ): ProviderRecord[] {
    const normalizedArea = serviceArea.trim().toLowerCase();

    if (!normalizedArea) {
      throw new Error("Service area is required.");
    }

    return [...this.providers.values()]
      .filter(provider =>
        provider.verificationStatus === "VERIFIED" &&
        provider.providerStatus === "ACTIVE" &&
        provider.serviceAreas.some(
          area => area.toLowerCase() === normalizedArea
        ) &&
        provider.services.some(
          service => service.category === category &&
            service.acceptingReferrals
        )
      )
      .map(provider => this.copyProvider(provider));
  }

  /**
   * Retrieve a provider by identifier.
   */
  getProvider(providerId: string): ProviderRecord {
    return this.copyProvider(
      this.requireProvider(providerId)
    );
  }

  /**
   * Update provider referral availability.
   */
  updateReferralAvailability(
    providerId: string,
    serviceId: string,
    accepting: boolean,
    actorId: string
  ): ProviderRecord {
    const provider = this.requireProvider(providerId);

    if (
      provider.verificationStatus !== "VERIFIED" ||
      provider.providerStatus !== "ACTIVE"
    ) {
      throw new Error("Only active verified providers may update availability.");
    }

    const service = provider.services.find(
      item => item.serviceId === serviceId
    );

    if (!service) {
      throw new Error("Provider service not found.");
    }

    service.acceptingReferrals = accepting;

    this.updateProvider(
      provider,
      "REFERRAL_AVAILABILITY_UPDATED",
      actorId
    );

    return this.getProvider(providerId);
  }

  /**
   * Suspend a provider pending investigation or review.
   */
  suspendProvider(
    providerId: string,
    actorId: string,
    reason: string
  ): ProviderRecord {
    if (!reason.trim()) {
      throw new Error("Suspension reason required.");
    }

    const provider = this.requireProvider(providerId);

    provider.providerStatus = "SUSPENDED";
    provider.verificationStatus = "SUSPENDED";

    this.updateProvider(
      provider,
      "PROVIDER_SUSPENDED",
      actorId
    );

    return this.getProvider(providerId);
  }

  /**
   * Retrieve registry audit history.
   */
  getAuditHistory(
    providerId: string
  ): ProviderAuditEvent[] {
    this.requireProvider(providerId);

    return this.auditEvents
      .filter(event => event.providerId === providerId)
      .map(event => ({ ...event }));
  }

  /**
   * Provide aggregate registry statistics.
   */
  getRegistryStatistics() {
    const all = [...this.providers.values()];

    return {
      totalProviders: all.length,

      verifiedProviders: all.filter(
        provider => provider.verificationStatus === "VERIFIED"
      ).length,

      pendingVerification: all.filter(
        provider => provider.verificationStatus === "PENDING_REVIEW"
      ).length,

      activeProviders: all.filter(
        provider => provider.providerStatus === "ACTIVE"
      ).length,

      suspendedProviders: all.filter(
        provider => provider.providerStatus === "SUSPENDED"
      ).length,

      totalServices: all.reduce(
        (total, provider) => total + provider.services.length,
        0
      ),
    };
  }

  private updateProvider(
    provider: ProviderRecord,
    action: string,
    actorId: string
  ): void {
    const previousVersion = provider.version;

    provider.version += 1;
    provider.updatedAt = this.dependencies.now();

    this.recordAudit(
      provider,
      action,
      actorId,
      previousVersion
    );
  }

  private recordAudit(
    provider: ProviderRecord,
    action: string,
    actorId: string,
    previousVersion: number
  ): void {
    this.auditEvents.push({
      eventId: this.dependencies.createId(),
      providerId: provider.providerId,
      action,
      actorId,
      timestamp: this.dependencies.now(),
      previousVersion,
      resultingVersion: provider.version,
    });
  }

  private requireProvider(
    providerId: string
  ): ProviderRecord {
    const provider = this.providers.get(providerId);

    if (!provider) {
      throw new Error("Provider not found.");
    }

    return provider;
  }

  private copyProvider(
    provider: ProviderRecord
  ): ProviderRecord {
    return structuredClone(provider);
  }
}
