/**
 * Preflight for signed Windows releases.
 *
 * Fails clearly when a signed ("official") release is requested without
 * signing credentials. Ordinary development builds stay unsigned and do
 * not run this check.
 *
 * Credentials come ONLY from the environment (CI secrets). Never commit
 * certificates, keys, or passwords:
 *   WIN_CSC_LINK          path or HTTPS URL to the Authenticode PFX file
 *   WIN_CSC_KEY_PASSWORD  password for the PFX file
 *
 * electron-builder picks these up automatically for the win target and
 * signs the application executable, helper binaries, and the installer.
 */

const required = ['WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD'];
const missing = required.filter((name) => !process.env[name]);

if (missing.length > 0) {
  console.error(
    `[signing] Signed release requested but missing credentials: ${missing.join(', ')}. ` +
      'Provide WIN_CSC_LINK and WIN_CSC_KEY_PASSWORD via CI secrets; refusing to produce an unsigned "official" release.'
  );
  process.exit(1);
}

console.log('[signing] Signing credentials present (values never printed).');
