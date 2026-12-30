# Automated Power Automate Sender (Google Cloud WIF → FCM HTTP v1)

Use this reference when a customer wants **Power Automate** (for example on a Dataverse row create/update or a scheduled broadcast) to send Firebase Cloud Messaging (FCM) notifications **without storing a long-lived Google service-account private key JSON**.

## Security model

- **No Google service-account private keys:** Power Automate exchanges a short-lived Microsoft Entra v2 app-only JWT for a 900-second Google Cloud access token scoped only to `https://www.googleapis.com/auth/firebase.messaging` via [Google Cloud Workload Identity Federation (WIF)](https://cloud.google.com/iam/docs/workload-identity-federation).
- **Exact application trust (never tenant-only):** Configure the Entra API to issue v2 access tokens (`"requestedAccessTokenVersion": 2`) and configure the Google OIDC provider attribute condition to require the tenant `tid` **and** exact v2 `azp` equality with the dedicated Entra sender application ID — never allow any app in the Entra tenant to impersonate the FCM service account.
- **Secure Inputs & Outputs:** Turn on **Secure Inputs** and **Secure Outputs** in Power Automate settings on every Key Vault, Entra token, Google STS, IAM Credentials, and FCM HTTP action so secrets and bearer tokens never appear in run history.
- **Bounded observability:** Log only the returned FCM message ID, HTTP status code, and sanitized error category (for example `UNREGISTERED` or `PERMISSION_DENIED`) — never tokens, headers, or credentials.
- **Non-sensitive payloads:** Keep notification text generic (for example `"New approval waiting"` + `data.recordId`) and fetch sensitive business fields over authenticated Dataverse APIs after the user opens the app.
- **Zero-secret alternative:** The flow below stores one Entra client secret in Azure Key Vault. Customers who prohibit static client secrets altogether can host the same WIF exchange behind an Azure Function or Logic App using **Azure Managed Identity** instead of Key Vault + client secret.

## Flow overview

```mermaid
sequenceDiagram
    participant PA as Power Automate flow
    participant KV as Azure Key Vault
    participant ENTRA as Microsoft Entra ID
    participant STS as Google STS
    participant IAM as Google IAM Credentials
    participant FCM as FCM HTTP v1

    PA->>KV: Get Entra client secret (Secure Outputs ON)
    KV-->>PA: Client secret
    PA->>ENTRA: Request client_credentials JWT
    ENTRA-->>PA: Entra app-only JWT (iss + appid/azp)
    PA->>STS: Exchange JWT (canonical WIF provider audience)
    STS-->>PA: Federated access token
    PA->>IAM: generateAccessToken (scope: firebase.messaging, 900s)
    IAM-->>PA: Short-lived Google access token
    PA->>FCM: POST /v1/projects/<project-id>/messages:send
    FCM-->>PA: Message ID or error status
```

## 1. One-time Entra ID & Azure Key Vault setup

1. Register a dedicated **Microsoft Entra ID** application for the push sender (separate from the mobile app's interactive sign-in registration). Note its **Application (client) ID** (`<entra-app-client-id>`) and **Directory (tenant) ID** (`<tenant-id>`).
2. Under **Expose an API**, set the Application ID URI to `api://<entra-app-client-id>`.
3. Under **Manage → Manifest**, set `"api": { "requestedAccessTokenVersion": 2 }` (or `"accessTokenAcceptedVersion": 2` in the legacy manifest view) so Entra issues **v2 access tokens** from `https://login.microsoftonline.com/<tenant-id>/v2.0` with `aud = <entra-app-client-id>` (the client-ID GUID, not the `api://` URI) and `azp = <entra-app-client-id>` ([Microsoft Entra access token claims reference](https://learn.microsoft.com/en-us/entra/identity-platform/access-token-claims-reference)). Without `requestedAccessTokenVersion: 2`, Entra issues v1 tokens with a different issuer and `appid` instead of `azp`, and Google STS rejects the exchange.
4. Create a client secret (with an expiry policy and rotation reminder) and store it in **Azure Key Vault** (for example secret name `fcm-wif-entra-client-secret`).
5. Request one test token locally and verify the decoded JWT carries `iss: "https://login.microsoftonline.com/<tenant-id>/v2.0"`, `aud: "<entra-app-client-id>"`, `tid: "<tenant-id>"`, and `azp: "<entra-app-client-id>"`.

## 2. One-time Google Cloud WIF & IAM setup

Replace `<firebase-project-id>`, `<google-project-number>`, `<tenant-id>`, and `<entra-app-client-id>` with your project values.

```bash
# Enable required Google Cloud APIs
gcloud services enable \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com \
  fcm.googleapis.com \
  --project="<firebase-project-id>"

# Create a dedicated least-privilege sender service account
gcloud iam service-accounts create fcm-power-automate-sender \
  --display-name="Power Automate FCM Sender" \
  --project="<firebase-project-id>"

# Grant only FCM send permission (avoid broad project roles)
gcloud projects add-iam-policy-binding "<firebase-project-id>" \
  --member="serviceAccount:fcm-power-automate-sender@<firebase-project-id>.iam.gserviceaccount.com" \
  --role="roles/firebasecloudmessaging.admin"

# Create a Workload Identity Pool
gcloud iam workload-identity-pools create "power-automate-pool" \
  --location="global" \
  --display-name="Power Automate Pool" \
  --project="<firebase-project-id>"

# Create the Microsoft Entra v2 OIDC provider restricted to the EXACT Entra app ID.
# Entra v2 access tokens set `aud` to the API's client-ID GUID (not `api://<id>`) and `azp` to the caller app ID.
gcloud iam workload-identity-pools providers create-oidc "entra-fcm-provider" \
  --location="global" \
  --workload-identity-pool="power-automate-pool" \
  --display-name="Entra FCM Sender" \
  --issuer-uri="https://login.microsoftonline.com/<tenant-id>/v2.0" \
  --allowed-audiences="<entra-app-client-id>" \
  --attribute-mapping="google.subject=assertion.sub,attribute.tid=assertion.tid,attribute.app=assertion.azp" \
  --attribute-condition="assertion.tid == '<tenant-id>' && assertion.azp == '<entra-app-client-id>'" \
  --project="<firebase-project-id>"

# Allow only this federated principal to impersonate the FCM sender service account
gcloud iam service-accounts add-iam-policy-binding \
  "fcm-power-automate-sender@<firebase-project-id>.iam.gserviceaccount.com" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/<google-project-number>/locations/global/workloadIdentityPools/power-automate-pool/attribute.app/<entra-app-client-id>" \
  --project="<firebase-project-id>"
```

## 3. Power Automate flow actions

Store non-secret identifiers (`tenantId`, `entraClientId`, `googleProjectNumber`, `firebaseProjectId`, `serviceAccountEmail`, `wifPoolId`, `wifProviderId`) in **Dataverse Environment Variables** so dev/test/prod ALM promotions require no flow edits.

Enable **Settings → Secure Inputs** and **Settings → Secure Outputs** on Steps 1–5.

### Step 1 — Azure Key Vault (`Get secret`)
- Read `fcm-wif-entra-client-secret` via an approved Key Vault connection.

### Step 2 — HTTP (`Get Entra JWT`)
- **Method:** `POST`
- **URI:** `https://login.microsoftonline.com/<tenant-id>/oauth2/v2.0/token`
- **Headers:** `Content-Type: application/x-www-form-urlencoded`
- **Body:**
  ```text
  grant_type=client_credentials&client_id=<entra-app-client-id>&client_secret=@{encodeUriComponent(outputs('Get_secret')?['body/value'])}&scope=api%3A%2F%2F<entra-app-client-id>%2F.default
  ```

### Step 3 — HTTP (`Exchange JWT at Google STS`)
- **Method:** `POST`
- **URI:** `https://sts.googleapis.com/v1/token`
- **Headers:** `Content-Type: application/json`
- **Body:**
  ```json
  {
    "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
    "audience": "//iam.googleapis.com/projects/<google-project-number>/locations/global/workloadIdentityPools/power-automate-pool/providers/entra-fcm-provider",
    "scope": "https://www.googleapis.com/auth/cloud-platform",
    "requested_token_type": "urn:ietf:params:oauth:token-type:access_token",
    "subject_token_type": "urn:ietf:params:oauth:token-type:jwt",
    "subject_token": "@{body('Get_Entra_JWT')?['access_token']}"
  }
  ```

### Step 4 — HTTP (`Generate 900s FCM Access Token`)
- **Method:** `POST`
- **URI:** `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/fcm-power-automate-sender@<firebase-project-id>.iam.gserviceaccount.com:generateAccessToken`
- **Headers:**
  - `Authorization: Bearer @{body('Exchange_JWT_at_Google_STS')?['access_token']}`
  - `Content-Type: application/json`
- **Body:**
  ```json
  {
    "scope": ["https://www.googleapis.com/auth/firebase.messaging"],
    "lifetime": "900s"
  }
  ```

### Step 5 — HTTP (`Send FCM HTTP v1 Notification`)
- **Method:** `POST`
- **URI:** `https://fcm.googleapis.com/v1/projects/<firebase-project-id>/messages:send`
- **Headers:**
  - `Authorization: Bearer @{body('Generate_900s_FCM_Access_Token')?['accessToken']}`
  - `Content-Type: application/json`

**Body — Broadcast to all signed-in users (`allUsers` topic):**
```json
{
  "message": {
    "topic": "allUsers",
    "notification": {
      "title": "Schedule updated",
      "body": "Open the app to review today's assignments."
    }
  }
}
```

**Body — Per-user send (recommended: loop over active rows in your Dataverse device-token table):**
```json
{
  "message": {
    "token": "@{items('Apply_to_each_device')?['cr123_fcmtoken']}",
    "notification": {
      "title": "Approval requested",
      "body": "A new request is waiting for your review."
    },
    "data": {
      "recordId": "@{triggerOutputs()?['body/cr123_requestid']}"
    },
    "android": {
      "priority": "high"
    }
  }
}
```

### Sign-out revocation, ownership transfer, and stale-token pruning (token-table targeting)

Topic unsubscribe does **not** invalidate an installation's FCM token, and `404 UNREGISTERED` pruning never fires while the token is still live — so leaving a previous user's row active in Dataverse leaks notifications on shared or kiosk devices. Follow all three safeguards:

1. **Revoke & rotate on sign-out:** In the mobile app, pass `onTokenRevoke` to `usePushNotifications(...)` and call `await revokePushRegistration(onTokenRevoke)` right before `useAuth().signOut()` (while the outgoing user's Dataverse session is still active). The wrapper deactivates/deletes the row in Dataverse and calls `deleteToken(messaging)` to invalidate the FCM token immediately (persisting offline failures to AsyncStorage for automatic retry on signed-out restart or resume via `app/_layout.tsx`).
2. **Unique-token ownership transfer on upsert:** Define a Dataverse alternate key (or lookup-before-create check) on `cr123_fcmtoken` so upserting a token for a newly signed-in user reassigns or deactivates any prior user's active binding for that token — never allow two active users to own the same `fcmToken`.
3. **Prune `404 UNREGISTERED` in Power Automate:** When Step 5 returns HTTP `404` with `error.details[].errorCode == "UNREGISTERED"`, deactivate or delete that device row in your Dataverse device-token table so rotated, revoked, or uninstalled tokens are cleaned up automatically.
