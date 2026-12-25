from __future__ import annotations


class AnalysisProviderConfigurationError(RuntimeError):
    """Raised for provider configuration problems without secret details."""


class AnalysisProviderDryRunError(RuntimeError):
    """Raised when a provider does not support an operation the caller should do with saved results."""


class StructuredOutputMalformedError(RuntimeError):
    """Raised when a structured provider payload cannot be parsed into the schema."""


class AnalysisProviderUnavailableError(RuntimeError):
    pass
