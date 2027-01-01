import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const args = new Set(process.argv.slice(2));
const modeArg = process.argv.find((a) => a.startsWith("--mode="));
const mode = modeArg ? modeArg.split("=")[1] : (args.has("--check") ? "check" : "dev");
const skipElectronBuild = args.has("--skip-electron-build");

const REQUIRED_ASSETS = [
  "StoreLogo.png",
  "Square44x44Logo.png",
  "Square44x44Logo.targetsize-48.png",
  "Square44x44Logo.altform-unplated_targetsize-48.png",
  "Square44x44Logo.targetsize-256.png",
  "Square44x44Logo.altform-unplated_targetsize-256.png",
  "Square150x150Logo.png",
  "Wide310x150Logo.png",
  "SplashScreen.png",
];

function readPkgVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const parts = String(pkg.version || "1.0.0").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const major = parts[0] ?? 1;
  const minor = parts[1] ?? 0;
  const patch = parts[2] ?? 0;
  return {
    semver: `${major}.${minor}.${patch}`,
    msixVersion: `${major}.${minor}.${patch}.0`,
  };
}

function runCommand(cmd, cmdArgs, extraEnv = {}) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32" && cmd.endsWith(".cmd"),
    env: { ...process.env, WINAPP_CLI_TELEMETRY_OPTOUT: "1", ...extraEnv },
  });
  if (res.status !== 0) {
    const safeArgs = cmdArgs.map((a, idx) =>
      idx > 0 && /password/i.test(cmdArgs[idx - 1]) ? "***" : a
    );
    throw new Error(`Command failed (${res.status}): ${cmd} ${safeArgs.join(" ")}`);
  }
}

function runWinapp(winappArgs) {
  const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
  runCommand(npxCmd, ["winapp", ...winappArgs]);
}

function shouldExcludeFromStaging(relPath) {
  const base = path.basename(relPath).toLowerCase();
  if (/\.(pfx|cer|msix|msixbundle|log)$/i.test(base)) return true;
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (base.startsWith("cookies")) return true;
  return false;
}

function copyDirFiltered(srcDir, destDir, relBase = "") {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const rel = relBase ? path.join(relBase, entry.name) : entry.name;
    if (shouldExcludeFromStaging(rel)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, destPath, rel);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function ensureUnpackedApp() {
  const unpackedDir = path.join(ROOT, "dist", "win-unpacked");
  const exePath = path.join(unpackedDir, "CoevasTerminal.exe");
  if (!skipElectronBuild || !fs.existsSync(exePath)) {
    console.log("Building unpacked Windows x64 Electron directory via electron-builder...");
    const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
    runCommand(npxCmd, ["electron-builder", "--win", "--x64", "--dir"]);
  }
  if (!fs.existsSync(exePath)) {
    throw new Error(`Unpacked Electron executable not found at ${exePath}`);
  }
  return unpackedDir;
}

function ensureMsixAssets() {
  const assetsDir = path.join(ROOT, "msix", "assets");
  const missing = REQUIRED_ASSETS.filter((name) => !fs.existsSync(path.join(assetsDir, name)));
  if (missing.length > 0) {
    console.log("Generating missing MSIX visual assets...");
    runCommand("powershell", [
      "-ExecutionPolicy", "Bypass",
      "-File", path.join(ROOT, "scripts", "generate-msix-assets.ps1"),
    ]);
  }
  return assetsDir;
}

function prepareStaging(stagingName) {
  const unpackedDir = ensureUnpackedApp();
  const assetsDir = ensureMsixAssets();
  const stagingDir = path.join(ROOT, "build-msix", stagingName);
  fs.rmSync(stagingDir, { recursive: true, force: true });
  copyDirFiltered(unpackedDir, stagingDir);
  copyDirFiltered(assetsDir, path.join(stagingDir, "Assets"));
  return stagingDir;
}

function getOrCreateDevCert(manifestPath) {
  const certDir = path.join(ROOT, "certs", "dev");
  const pfxPath = path.join(certDir, "coevas-dev.pfx");
  const pwFile = path.join(certDir, ".cert-password");
  fs.mkdirSync(certDir, { recursive: true });

  let password = process.env.COEVAS_DEV_CERT_PASSWORD || "";
  if (!password && fs.existsSync(pwFile)) {
    password = fs.readFileSync(pwFile, "utf8").trim();
  }
  if (!password) {
    password = crypto.randomBytes(24).toString("hex");
    fs.writeFileSync(pwFile, password, { encoding: "utf8", mode: 0o600 });
  }

  if (!fs.existsSync(pfxPath)) {
    console.log("Generating development self-signed certificate (NOT installed to machine store)...");
    runWinapp([
      "cert", "generate",
      "--manifest", manifestPath,
      "--output", pfxPath,
      "--password", password,
      "--export-cer",
      "--if-exists", "Skip",
    ]);
  }

  return { pfxPath, password };
}

function validateStoreIdentity(raw) {
  const errors = [];
  if (!raw || typeof raw !== "object") {
    return ["Identity configuration must be a JSON object."];
  }
  const identityName = String(raw.identityName || "").trim();
  const publisher = String(raw.publisher || "").trim();
  const publisherDisplayName = String(raw.publisherDisplayName || "").trim();
  const version = String(raw.version || "").trim();
  const arch = String(raw.processorArchitecture || "x64").trim();

  if (!identityName || identityName.includes("REPLACE_WITH") || identityName === "OpenrootSystems.CoevasTerminal.Dev") {
    errors.push("identityName must be the real reserved Package Identity Name from Microsoft Partner Center (not a placeholder or dev identity).");
  }
  if (!publisher || publisher.includes("REPLACE_WITH") || publisher === "CN=OpenrootSystems.Dev" || !/^CN=.+/.test(publisher)) {
    errors.push("publisher must be the exact Partner Center Publisher DN (e.g. CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX).");
  }
  if (!publisherDisplayName) {
    errors.push("publisherDisplayName is required.");
  }
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(version)) {
    errors.push("version must be a 4-part MSIX version (e.g. 1.5.0.0).");
  }
  if (arch !== "x64") {
    errors.push(`processorArchitecture must be "x64" (received "${arch}").`);
  }
  return errors;
}

function buildDevMsix() {
  const { msixVersion } = readPkgVersion();
  const srcManifestPath = path.join(ROOT, "msix", "dev", "Package.appxmanifest");
  const renderedManifestDir = path.join(ROOT, "build-msix", "dev");
  fs.mkdirSync(renderedManifestDir, { recursive: true });
  const manifestPath = path.join(renderedManifestDir, "Package.appxmanifest");
  const devXml = fs.readFileSync(srcManifestPath, "utf8")
    .replace(/Version="[^"]+"/, `Version="${msixVersion}"`);
  fs.writeFileSync(manifestPath, devXml, "utf8");

  const stagingDir = prepareStaging("staging-dev");
  const { pfxPath, password } = getOrCreateDevCert(manifestPath);

  const outDir = path.join(ROOT, "artifacts", "msix", "dev");
  fs.mkdirSync(outDir, { recursive: true });
  const outMsix = path.join(outDir, "CoevasTerminal-Dev-x64.msix");

  console.log(`Packaging Development MSIX (${msixVersion})...`);
  runWinapp([
    "package", stagingDir,
    "--manifest", manifestPath,
    "--output", outMsix,
    "--cert", pfxPath,
    "--cert-password", password,
  ]);

  console.log(`\nDevelopment MSIX created: ${outMsix}`);
  console.log("Note: This package is signed with a local development certificate for testing only.");
  console.log("To install locally, first trust certs\\dev\\coevas-dev.cer (requires admin approval).");
}

function buildStoreMsix() {
  const identityFile = process.env.COEVAS_STORE_IDENTITY_FILE
    ? path.resolve(ROOT, process.env.COEVAS_STORE_IDENTITY_FILE)
    : path.join(ROOT, "config", "msix.store-identity.json");

  if (!fs.existsSync(identityFile)) {
    console.error(`Missing Microsoft Store identity file: ${identityFile}`);
    console.error("Copy config/msix.store-identity.example.json to config/msix.store-identity.json and fill in your Partner Center identity values.");
    process.exit(1);
  }

  const identity = JSON.parse(fs.readFileSync(identityFile, "utf8"));
  const errors = validateStoreIdentity(identity);
  if (errors.length > 0) {
    console.error("Invalid Microsoft Store identity configuration:");
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }

  const templatePath = path.join(ROOT, "msix", "store", "Package.appxmanifest.template");
  const renderedManifestDir = path.join(ROOT, "build-msix", "store");
  fs.mkdirSync(renderedManifestDir, { recursive: true });
  const renderedManifestPath = path.join(renderedManifestDir, "Package.appxmanifest");

  const escapeXml = (s) => String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  const manifestXml = fs.readFileSync(templatePath, "utf8")
    .replaceAll("__IDENTITY_NAME__", escapeXml(identity.identityName))
    .replaceAll("__PUBLISHER__", escapeXml(identity.publisher))
    .replaceAll("__PUBLISHER_DISPLAY_NAME__", escapeXml(identity.publisherDisplayName))
    .replaceAll("__VERSION__", escapeXml(identity.version))
    .replaceAll("__ARCH__", escapeXml(identity.processorArchitecture || "x64"));

  fs.writeFileSync(renderedManifestPath, manifestXml, "utf8");

  const stagingDir = prepareStaging("staging-store");
  const outDir = path.join(ROOT, "artifacts", "msix", "store");
  fs.mkdirSync(outDir, { recursive: true });
  const shortVersion = identity.version.split(".").slice(0, 3).join(".");
  const outMsix = path.join(outDir, `CoevasTerminal-${shortVersion}-x64.msix`);

  console.log(`Packaging unsigned Microsoft Store MSIX (${identity.version})...`);
  runWinapp([
    "package", stagingDir,
    "--manifest", renderedManifestPath,
    "--output", outMsix,
    "--no-sign",
  ]);

  console.log(`\nUnsigned Store submission MSIX created: ${outMsix}`);
  console.log("Upload this package directly to Microsoft Partner Center for Store certification and signing.");
}

function inspectMsixArchive(msixPath) {
  const psScript = `
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead('${msixPath.replace(/'/g, "''")}')
    try {
      $entries = $zip.Entries | ForEach-Object { $_.FullName }
      $sig = Get-AuthenticodeSignature '${msixPath.replace(/'/g, "''")}'
      [PSCustomObject]@{
        entryCount = $entries.Count
        hasManifest = ($entries -contains 'AppxManifest.xml')
        hasExe = ($entries -contains 'CoevasTerminal.exe')
        hasStoreLogo = ($entries -contains 'Assets/StoreLogo.png')
        hasForbidden = @($entries | Where-Object { $_ -match '(^|/)cookies[^/]*$|\\.(pfx|cer|msix|msixbundle|enc|log)$|(^|/)\\.env(\\.|$)' })
        sigStatus = [string]$sig.Status
        sigSubject = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { $null }
      } | ConvertTo-Json -Compress
    } finally {
      $zip.Dispose()
    }
  `;
  const raw = execFileSync("powershell", ["-NoProfile", "-Command", psScript], { encoding: "utf8" });
  return JSON.parse(raw);
}

function checkMsixSetup() {
  const devManifest = fs.readFileSync(path.join(ROOT, "msix", "dev", "Package.appxmanifest"), "utf8");
  const storeTemplate = fs.readFileSync(path.join(ROOT, "msix", "store", "Package.appxmanifest.template"), "utf8");
  const exampleCfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "msix.store-identity.example.json"), "utf8"));

  if (!devManifest.includes('Executable="CoevasTerminal.exe"') || !devManifest.includes('runFullTrust')) {
    throw new Error("Dev manifest missing required Executable or runFullTrust capability.");
  }
  if (!storeTemplate.includes("__IDENTITY_NAME__") || storeTemplate.includes("OpenrootSystems.CoevasTerminal.Dev")) {
    throw new Error("Store manifest template is invalid or contains dev identity.");
  }
  if (validateStoreIdentity(exampleCfg).length === 0) {
    throw new Error("Example Store config should contain placeholder values, not a valid identity.");
  }

  const assetsDir = path.join(ROOT, "msix", "assets");
  for (const asset of REQUIRED_ASSETS) {
    if (!fs.existsSync(path.join(assetsDir, asset))) {
      throw new Error(`Missing MSIX visual asset: ${asset}`);
    }
  }

  const devMsix = path.join(ROOT, "artifacts", "msix", "dev", "CoevasTerminal-Dev-x64.msix");
  if (fs.existsSync(devMsix)) {
    const report = inspectMsixArchive(devMsix);
    if (!report.hasManifest || !report.hasExe || !report.hasStoreLogo) {
      throw new Error(`Dev MSIX archive missing required entries: ${JSON.stringify(report)}`);
    }
    if (report.hasForbidden && report.hasForbidden.length > 0) {
      throw new Error(`Dev MSIX contains forbidden files: ${report.hasForbidden.join(", ")}`);
    }
    console.log("Dev MSIX validation passed:", JSON.stringify(report));
  } else {
    console.log("Note: Dev MSIX artifact not built yet; static manifest/asset checks passed.");
  }
}

if (mode === "dev") {
  buildDevMsix();
} else if (mode === "store") {
  buildStoreMsix();
} else if (mode === "check") {
  checkMsixSetup();
} else {
  console.error(`Unknown mode: ${mode}`);
  process.exit(1);
}
