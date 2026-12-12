export const ldapLoginErrorCode = 'LDAP-login-error'

export const ldapLoginErrorReason = Object.freeze({
  authenticationFailed: 'authentication-failed',
  accountConflict: 'account-conflict',
  missingEmail: 'missing-email',
})

// The login server sends a stable reason; the browser chooses the language.
export function ldapLoginErrorKey(error) {
  if (error?.error !== ldapLoginErrorCode) return undefined

  switch (error.details) {
    case ldapLoginErrorReason.accountConflict:
      return 'login.ldap_account_conflict'
    case ldapLoginErrorReason.missingEmail:
      return 'login.ldap_missing_email'
    default:
      return 'login.ldap_authentication_failed'
  }
}
