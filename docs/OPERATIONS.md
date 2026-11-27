# Deployment and recovery runbook

## Local reviewer walkthrough

Use Node 24 LTS, npm and your existing checkout:

```sh
npm ci
cp firebase-applet-config.example.json firebase-applet-config.json
npm run enterprise:build
npm run enterprise:demo
```

Open the printed loopback URL (default http://127.0.0.1:4185). The local sample workspace requires no real Firebase sign-in. Its order writes genuinely persist in `runtime/demo.sqlite` and survive restart, but do not dispatch real deliveries. Never deploy this sample mode or load real company/customer records into it.

Walkthrough: open **New workspace**, register a driver, create an order, assign the driver, start delivery and mark it delivered. Under **Team access**, create a synthetic email invitation and revoke it. Use **Audit history** to inspect these changes. Refresh or restart the local service to check persistence.

## Production configuration — prerequisite, not a completed deployment

1. Provision a supported persistent volume or first migrate the repository to a managed database. Do not put SQLite on ephemeral preview storage.
2. For Google sign-in, enable the Google provider in Firebase Authentication and configure the OAuth support email. Add the exact application hostname to Firebase Authentication's authorized domains and use the Firebase web app's own `authDomain`, app ID, API key and project ID in the browser build. Supply server-side application default credentials for the same project and set `FIREBASE_PROJECT_ID`. Keep service accounts and private keys outside the repository and browser bundle.
3. Set `APP_ORIGIN` to the exact HTTPS app origin, `OPTIR_DB` to a durable private path, PORT as appropriate and NODE_ENV=production. Do not set OPTIR_LOCAL_DEMO or FIREBASE_AUTH_EMULATOR_HOST.
4. Choose the onboarding mode. Set `OPTIR_SELF_SERVE=1` to let verified Google accounts create workspaces. For an invite-only rollout, omit that flag and provision the first administrator by verified Firebase UID from a trusted operator shell. Workspace admins can invite their teammates by email in either mode.

```sh
node enterprise/provision.mjs company-01 "Example Logistics" VERIFIED_FIREBASE_UID
npm run enterprise:build
npm run enterprise:start
```

The service is separate from `server.ts`. Route only the enterprise service for enterprise data. Legacy Firestore demo routes and its unsigned operational endpoints are outside this service's protection boundary and must not be represented as enterprise endpoints.

5. Put the service behind managed TLS and preserve the configured app Host header at the trusted reverse proxy. Verify the **Continue with Google** flow in the browser on that hostname, including first sign-in, sign-out, workspace creation when enabled, and a second verified Google account accepting an invitation. Then check role changes, immediate revocation, backup restore, gateway limits and monitoring before customer acceptance.

## Container deployment package

`Dockerfile.operations` packages only the operations service, runs as the unprivileged Node user, and uses `/data/operations.sqlite`. Mount a persistent volume at `/data`; run a single replica. Expose the container only through a TLS reverse proxy that preserves APP_ORIGIN's Host. The health check verifies process response only.

Build with a public Firebase web configuration matching the server project:

```sh
docker build -f Dockerfile.operations --build-arg FIREBASE_PROJECT_ID=YOUR_REAL_PROJECT --secret id=firebase_web_config,src=/private/firebase-web.json -t optiroute-operations:review .
```

The build rejects placeholder fields, malformed auth domains and mismatched projects. This validates configuration shape, not actual identity access. The public web configuration is compiled into browser assets; it is not a service-account credential. Never use an ADC/service-account file as that build secret.

At runtime supply NODE_ENV=production, APP_ORIGIN, FIREBASE_PROJECT_ID and GOOGLE_APPLICATION_CREDENTIALS pointing to a read-only server credential mount. Mount `/data` read-write for UID 1000 and keep credentials out of the image. Omit OPTIR_LOCAL_DEMO and emulator settings. Apply read-only root filesystem, a temporary `/tmp` mount, no-new-privileges and dropped Linux capabilities in the hosting runtime. Configure gateway limits, TLS and off-host encrypted backups before customer use.

Container execution has not been verified on this laptop: Docker CLI exists, but the Docker Desktop Linux engine is unavailable. Test image build, volume permissions, credential startup, real sign-in and restore in staging before promotion. No hosting destination or paid infrastructure has been provisioned by this package.

## Consistent backup

```sh
node enterprise/backup.mjs backups/operations-YYYYMMDD.sqlite
```

Set OPTIR_DB for a nondefault source. The command uses SQLite's backup API (including WAL state), refuses to overwrite an existing destination and checks the backup's integrity/schema. Treat backups as confidential. Add encryption, restricted storage, retention and off-host copies before production. Do not copy just a live `.sqlite` file while ignoring its WAL.

Restore only during controlled downtime: stop all writers, verify a backup with SQLite integrity checks, preserve the old database and its sidecars for rollback, restore the backup into an empty verified data directory, restart and check memberships/order counts/audit continuity. Do not blindly mix old WAL files with a restored database. Restore acceptance on an independent environment is still required.

## Failures and rollout

- Missing credentials/config: service refuses production startup; no fallback to sample identity.
- Database schema 2 adds workspace creation records, optional member email and invitations. The service migrates schema 1 inside a transaction and refuses newer schemas. Take and verify a backup before upgrading. A rollback to the previous binary requires restoring a schema 1 backup.
- Stale update/capacity conflict: 409 with no partial assignment or audit success; refresh the record.
- Expired token: 401; sign in again. Browser obtains a current token for requests.
- Local disk/full/process failure: transaction durability depends on SQLite/filesystem and storage configuration. Backups and host monitoring remain operator responsibilities.

The service's health endpoint is process health, not proof that Google authentication, storage backups or end-to-end delivery works. No uptime/SLA/SOC2 claim is made.
