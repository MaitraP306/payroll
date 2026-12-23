# Payroll AI backend (Render)

This Express service replaces the Firebase Cloud Function used for DeepSeek schedule parsing. It verifies Firebase Authentication ID tokens with Firebase Admin, checks `storeAccess/{uid}.storeIds`, then calls DeepSeek. It does not write employees or shifts; the signed-in client writes those to Firestore using the existing Firestore rules and batch import.

## Render deployment

1. Push this repository to GitHub.
2. In Render, create a **Web Service** from the repository.
3. Set **Root Directory** to `render-backend`.
4. Build command: `npm install`; Start command: `npm start`.
5. Choose the Free instance plan if desired.
6. Add environment variables:
   - `DEEPSEEK_API_KEY`: a newly generated DeepSeek key. Revoke the key previously pasted into chat/terminal.
   - `FIREBASE_SERVICE_ACCOUNT_JSON`: the complete JSON contents of a Firebase service-account key for the same Firebase project. Keep this secret private; never commit it.
   - `ALLOWED_ORIGINS`: comma-separated exact origins, e.g. `http://localhost:5173,https://your-app.example` (no trailing slash).
   - `DEEPSEEK_MODEL`: `deepseek-chat` (optional; default is this value).
7. Deploy. Verify `https://YOUR-SERVICE.onrender.com/health` returns `{"status":"ok"}`.

## Frontend configuration

In the React project's `.env.local`, add:

```env
VITE_AI_API_URL=https://YOUR-SERVICE.onrender.com
```

Restart Vite after changing `.env.local`. On Render, include the deployed frontend's origin in `ALLOWED_ORIGINS` and redeploy the service after changing environment variables.

## Firebase service account

In Firebase Console, open Project settings → Service accounts → Generate new private key. Store the entire downloaded JSON as the Render environment variable `FIREBASE_SERVICE_ACCOUNT_JSON`. The service account should belong to the same project used by the frontend. Do not upload the JSON to GitHub or put it in a `VITE_` variable. If your organization requires least privilege, use a dedicated service account with only the Firestore read permissions needed for `storeAccess` and Firebase token verification permissions; test carefully before deploying.

## Local backend testing

```bash
cd render-backend
npm install
cp .env.example .env
# Fill .env with real values; do not commit it.
npm start
```

The browser frontend must use `VITE_AI_API_URL=http://localhost:10000` locally and the backend's `ALLOWED_ORIGINS` must include `http://localhost:5173`.

## Notes

- Render Free services can spin down after inactivity; the first request after idle may take longer.
- The browser still handles PDF text extraction, OCR (Tesseract.js), and Excel/CSV extraction.
- This API only parses text. It does not create employee or shift documents.
- Requests require a valid Firebase ID token and the caller must have access to the requested store.
- The API is rate-limited to 30 requests per IP per 15 minutes. Adjust only if your use case requires it.
