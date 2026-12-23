# Northstar — Firebase Authentication Starter

A responsive React + TypeScript authentication interface with Firebase Authentication. The project is intentionally delivered **without Firebase credentials**. Add your Firebase Web App configuration later in `.env.local`.

## Included

- Email/password sign-in
- Account creation with display name
- Password reset email flow
- Firebase auth-state persistence and protected routing
- Authenticated `/done` page: the word **“Done.”** fills the viewport
- Sign-out control
- Responsive desktop/mobile layouts
- Form validation, loading states, and readable Firebase error messages
- Environment-variable configuration; no credentials committed

## Run locally

```bash
npm install
cp .env.example .env.local
npm run dev
```

The app can be explored before Firebase is configured. Auth submissions display a setup message until valid Firebase values are supplied.

## Connect Firebase later

1. Create a project at [Firebase Console](https://console.firebase.google.com/).
2. Add a Web app and copy its configuration values into `.env.local`.
3. In **Authentication → Sign-in method**, enable **Email/Password**.
4. Add the local and production domains under **Authentication → Settings → Authorized domains**.
5. Restart the Vite dev server after editing `.env.local`.

Use the variable names in `.env.example`. Vite exposes `VITE_` variables to browser code, so these are Firebase client configuration values, **not server secrets**. Never put service-account private keys or Admin SDK credentials in this frontend project.

## Routes

| Path | Access | Purpose |
|---|---|---|
| `/login` | Public | Sign in |
| `/signup` | Public | Create an account |
| `/forgot-password` | Public | Send password reset email |
| `/done` | Authenticated | Full-screen “Done.” landing page |

Unauthenticated visitors to `/done` are redirected to `/login`. Authenticated visitors are sent to `/done` after successful sign-in or registration through Firebase's auth-state listener.

## Design analysis

### 1. Visual direction

The interface uses a restrained editorial direction rather than the common “AI SaaS” visual recipe. It avoids gradients on every surface, floating glass cards, excessive pill controls, decorative dashboard metrics, and generic illustrations. The desktop layout is an asymmetric split: a deep-blue brand panel establishes tone, while a warm near-white form area prioritizes legibility and task completion.

### 2. Colour system

- **Ink navy (`#102c50`)** anchors the brand panel and conveys stability.
- **Action blue (`#20558a`)** is reserved for the primary action, keeping interaction hierarchy clear.
- **Pale blue (`#8eb9e8`)** is a restrained accent, not a competing highlight.
- **Cool off-white (`#f8fafc`)** softens the canvas and prevents the page from feeling clinical.
- **Slate neutrals** carry labels, helper text, and secondary actions without reducing contrast excessively.

The result is recognizably blue without making every component blue. Colour communicates hierarchy: brand, action, focus, and supporting information each have a distinct role.

### 3. Layout and hierarchy

On desktop, the brand panel occupies slightly less than half the viewport. Its headline is intentionally short, with generous negative space and a subtle orbital motif that gives the panel depth without becoming an illustration. The form column is narrow (390px maximum) to keep line lengths and input scanning comfortable. On mobile, the decorative panel is removed rather than compressed into a cramped banner; a compact wordmark takes its place.

### 4. Typography

Manrope is used for display typography and DM Sans for interface text. The display face gives the brand and page titles a distinct voice; the more neutral text face keeps labels, fields, and supporting copy practical. Tight display tracking is balanced by relaxed body line-height. The design does not rely on oversized type everywhere: scale is reserved for the headline and authenticated landing page.

### 5. Form interaction

Inputs have clear labels outside the field, quiet placeholders, a visible focus ring, and a consistent 48px target height. The password visibility control is a real button with an accessible label. Primary actions have a clear hover and disabled/loading state. Errors appear adjacent to the form rather than in browser alerts. Password reset uses Firebase's reset-email API and avoids confirming whether an address is registered.

### 6. Authenticated landing page

After Firebase confirms the user's session, `/done` becomes available. “Done.” is centered and scaled responsively to dominate the entire viewport. The background is a single saturated blue with extremely subtle concentric outlines; there is no secondary content competing with the requested message. A small sign-out action remains in the upper-right corner so the session can be ended without compromising the composition.

### 7. Accessibility and implementation notes

- Semantic labels, native form submission, keyboard-operable buttons, and `aria-live`-appropriate status messaging are used.
- Focus styles are visible and not removed.
- Firebase's `onAuthStateChanged` is the source of truth for route protection; a client-side route guard is a UX control, not authorization for protected backend data. Enforce authorization in Firestore/Storage Security Rules or your backend as well.
- The project currently uses email/password only. Google sign-in, email verification enforcement, MFA, rate limiting beyond Firebase's protections, and custom branded email templates can be added when requirements are known.

## Suggested next steps once keys are available

- Add `.env.local` with the Firebase Web App config.
- Confirm the desired auth providers and whether email verification should be mandatory.
- Configure Firebase authorized domains and Firestore/Storage rules if the app will access user data.

## Employee scheduling workspace

After authentication, `/done` now opens the Schedule workspace. The workspace uses Cloud Firestore and stores one document per employee shift in the `scheduleEntries` collection.

### Configure Firestore

1. In the Firebase console, open **Build → Firestore Database** and create a database.
2. Open **Rules**, paste the contents of `firestore.rules`, and publish them.
3. Keep the existing Firebase Web App configuration in `.env.local`.
4. Install dependencies and run the app:

   ```bash
   npm install
   npm run dev
   ```

The included Firestore rule is a starter rule: any signed-in user can read and modify the shared schedule. Before using real employee information in production, replace it with store/team membership and role-based rules. Do not rely on hiding UI controls as authorization.

### Schedule data model

Each `scheduleEntries/{documentId}` document contains:

| Field | Type | Description |
|---|---|---|
| `date` | string (`YYYY-MM-DD`) | Local schedule date; queried by exact date |
| `employeeName` | string | Employee display name |
| `role` | string | Position or shift role |
| `startTime` | string (`HH:mm`) | Local shift start |
| `endTime` | string (`HH:mm`) | Local shift end |
| `breakMinutes` | number | Unpaid/recorded break duration in minutes |
| `notes` | string | Optional shift notes |
| `createdBy` | string | Firebase Authentication UID of the creator |
| `createdAt`, `updatedAt` | timestamp | Firestore server timestamps |

The date field is stored as a local calendar date string rather than a UTC timestamp. This avoids shifts moving to the previous/next day when a browser in another time zone reads them. The current view subscribes to the selected date with a Firestore realtime query. Inline edits save on blur; new shifts and deletions are written directly to Firestore.

### Spreadsheet import

Import `.xlsx`, `.xls`, or `.csv`. A starter file is included as `schedule-import-template.csv`. The first worksheet is read. Column names are matched case-insensitively and punctuation-insensitively. Required columns:

- `Employee` (also accepts `Employee Name`, `Name`, or `Staff`)
- `Date` (also accepts `Shift Date` or `Schedule Date`)

Optional columns: `Role` / `Position`, `Start` / `Start Time`, `End` / `End Time`, `Break` / `Break Minutes`, and `Notes` / `Comments`. Dates should be Excel dates or ISO-style `YYYY-MM-DD`; times should be Excel time cells or `HH:mm`. Imported rows are appended; importing the same file twice will create duplicate shifts. Review the file before importing.

### Export

- **XLSX:** structured workbook with one row per visible-date shift.
- **PDF:** landscape A4 schedule sheet.
- **PNG:** high-resolution image of the schedule table.

Exports are generated in the browser; no schedule data is sent to a third-party export service.

### Design rationale

The workspace intentionally uses a restrained operations-tool visual language rather than a marketing dashboard. A fixed dark-navy rail establishes navigation and persistent account context, while the light work surface keeps the schedule legible for long editing sessions. Blue is reserved for primary actions, active navigation, and focus states; muted slate carries secondary information. The three compact summary metrics answer immediate staffing questions without competing with the schedule itself.

The date control is the primary scope selector because schedules are date-indexed. Search, import, and export sit in the table toolbar, adjacent to the data they operate on. The table is deliberately dense and spreadsheet-like: inline fields reduce modal friction for corrections, while a separate add-shift dialog handles multi-field creation. Empty states provide a direct first action rather than decorative filler. On smaller screens the navigation compresses and the table scrolls horizontally instead of forcing unreadably narrow columns.

### Current scope and production considerations

This is a single-day shift planner, not yet a full workforce-management system. It does not currently include employee master records, recurring shift templates, availability, conflict/overtime validation, approval workflows, payroll calculations, or store-level access controls. Those should be added as explicit business rules before production use. The current import appends rows and does not deduplicate or overwrite existing shifts.
