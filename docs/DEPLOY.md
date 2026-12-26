# Deployment

Get it working on your PC first.

## Database
Create a project at neon.tech and copy the connection string into `DATABASE_URL`.
Neon stores both the data and the document vectors (pgvector).

## Option A: Google AI Studio Starter Tier (no card, if your account is eligible)
1. Push the repository to GitHub.
2. In AI Studio choose Build, then Import from GitHub. Keep the app as it is:
   build with `npm run build`, start with `npm start`.
3. Add the secrets `DATABASE_URL`, `GEMINI_API_KEY`, `GOOGLE_CLIENT_ID`, `ADMIN_EMAILS` and `NODE_ENV=production`.
4. Publish, then check that `/health` returns `{"ok":true}`.
5. Add the public URL to **Authorised JavaScript origins** of your Google client, or sign-in will fail.

There is no scheduler here: process queued emails with the button on `/admin/inbox`.

## Option B: Cloud Run with the gcloud CLI
This needs a billing account with a payment card. Usage above the free allowance costs money,
so set a budget alert first. An alert warns you; it does not stop spending.

### Project
Install the gcloud CLI, then:
```bash
gcloud auth login
gcloud projects create YOUR-PROJECT-ID
gcloud config set project YOUR-PROJECT-ID
# link billing in the console, then:
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com cloudscheduler.googleapis.com
```

### Settings file
Create `env.yaml` in this folder (it holds secrets: never commit it; delete it after deploying):
```yaml
NODE_ENV: "production"
GEMINI_API_KEY: "..."
GROQ_API_KEY: "..."
DATABASE_URL: "..."
GOOGLE_CLIENT_ID: "....apps.googleusercontent.com"
ADMIN_EMAILS: "you@gmail.com"
ADMIN_KEY: "a-long-random-word"   # only for the scheduler below
```
For real projects use Secret Manager instead of plain environment variables.

### Deploy
```bash
gcloud run deploy ai-helpdesk-agent --source . --region us-central1 --allow-unauthenticated \
  --env-vars-file env.yaml --memory 512Mi --cpu 1 --min-instances 0 --max-instances 1
```
In PowerShell write it on one line. Add the printed URL to **Authorised JavaScript origins** of your Google client,
then open it and sign in.

### Automation on a schedule
Cloud Run sleeps between requests, so a scheduler wakes it (the free tier includes a few jobs):
```bash
gcloud scheduler jobs create http helpdesk-tick --location us-central1 --schedule "*/15 * * * *" --uri "https://YOUR-URL/internal/tick" --http-method POST --headers "x-access-key=YOUR_ADMIN_KEY"
gcloud scheduler jobs create http helpdesk-report --location us-central1 --schedule "55 23 * * *" --uri "https://YOUR-URL/internal/report" --http-method POST --headers "x-access-key=YOUR_ADMIN_KEY"
```

### Check
- `https://YOUR-URL/health` returns `{"ok":true}`
- Ask a policy question, request a refund, approve it on /admin/approvals
- Logs: `gcloud run services logs read ai-helpdesk-agent --region us-central1`

### Keep the cost low
- Keep `--max-instances 1` and `--min-instances 0`.
- Delete old images in Artifact Registry (free storage is small).
- Remove everything when finished: `gcloud projects delete YOUR-PROJECT-ID`
