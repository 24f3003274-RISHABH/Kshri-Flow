export type ErrorActionKind = 'reconnect_google' | 'open_vault' | 'open_billing' | null;

export interface ActionableErrorInfo {
  title: string;
  guidance: string;
  actionLabel?: string;
  actionKind: ErrorActionKind;
  rawError: string;
}

/**
 * Translates raw backend, Google OAuth, SMTP, SSRF, sandbox, and billing errors
 * into clear, human-readable guidance with 1-click remediation actions.
 */
export function formatActionableNodeError(rawError: string): ActionableErrorInfo {
  const msg = (rawError || '').trim();
  const lower = msg.toLowerCase();

  if (
    lower.includes('401') ||
    lower.includes('invalid_grant') ||
    lower.includes('invalid credentials') ||
    lower.includes('token expired') ||
    lower.includes('access token') ||
    lower.includes('google account not connected') ||
    lower.includes('oauth')
  ) {
    return {
      title: 'Google authentication expired or missing',
      guidance:
        'Your Google OAuth token needs to be connected or refreshed. Click below to reconnect your Google Account or add a Gmail App Password.',
      actionLabel: 'Reconnect Google',
      actionKind: 'reconnect_google',
      rawError: msg,
    };
  }

  if (lower.includes('ssrf guard') || lower.includes('restricted internal') || lower.includes('private ipv')) {
    return {
      title: 'Outbound URL blocked by SSRF Guard',
      guidance:
        'Kshri Flow blocks requests to localhost, private RFC1918 networks, and cloud metadata IPs. Use a public HTTPS endpoint instead.',
      actionKind: null,
      rawError: msg,
    };
  }

  if (lower.includes('quota') || lower.includes('execution limit') || lower.includes('plan')) {
    return {
      title: 'Workspace quota reached',
      guidance: 'This workspace has reached its current plan limit. Upgrade your plan in Billing to continue executing.',
      actionLabel: 'Open Billing',
      actionKind: 'open_billing',
      rawError: msg,
    };
  }

  if (lower.includes('smtp') || lower.includes('535') || lower.includes('username and password not accepted')) {
    return {
      title: 'Gmail SMTP authentication failed',
      guidance:
        'Verify that 2-Step Verification is enabled and you entered a 16-character Google App Password in Credentials Manager.',
      actionLabel: 'Open Vault',
      actionKind: 'open_vault',
      rawError: msg,
    };
  }

  if (lower.includes('sandbox security violation') || lower.includes('script execution timed out')) {
    return {
      title: 'Sandboxed JavaScript / Expression blocked',
      guidance:
        'Expressions and Code nodes execute in a strict 1000ms sandbox without access to Node.js process, filesystem, or require().',
      actionKind: null,
      rawError: msg,
    };
  }

  if (lower.includes('credential') || lower.includes('hmac') || lower.includes('unauthorized')) {
    return {
      title: 'Missing or invalid credential',
      guidance: 'Check that the selected Vault credential is valid and matches this service’s authentication format.',
      actionLabel: 'Open Vault',
      actionKind: 'open_vault',
      rawError: msg,
    };
  }

  return {
    title: 'Node execution failed',
    guidance: msg || 'Inspect the parameters and upstream input data, then click Test Step to retry.',
    actionKind: null,
    rawError: msg,
  };
}
