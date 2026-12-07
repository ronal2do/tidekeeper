// Stands in for @azure/identity, which tedious loads for Microsoft Entra sign-in. Tidekeeper
// signs in to SQL Server with a SQL login only, and the real package would add about 1 MB.
class Unsupported {
  constructor() {
    throw new Error('Microsoft Entra (Azure AD) sign-in is not supported by Tidekeeper; use a SQL login.')
  }
}
module.exports = {
  ClientSecretCredential: Unsupported,
  DefaultAzureCredential: Unsupported,
  ManagedIdentityCredential: Unsupported,
  UsernamePasswordCredential: Unsupported
}
