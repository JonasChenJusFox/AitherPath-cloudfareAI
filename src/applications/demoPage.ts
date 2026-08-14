/**
 * Stable values used by the human-in-the-loop demonstration.
 *
 * The page is intentionally self-contained and never sends data to an
 * external service. It gives the application workflow a deterministic form
 * on which to demonstrate an unknown screening question, a manual security
 * checkpoint, and explicit final-submit approval.
 */
export const APPLICATION_DEMO_PATH = "/demo/application-form";
export const APPLICATION_DEMO_QUESTION =
  "What is your favorite programming language and why?";
export const APPLICATION_DEMO_RECEIPT_ID = "AITHERPATH-DEMO-0001";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/** Render a harmless, deterministic ATS-like page for the takeover lab. */
export function renderApplicationDemoPage() {
  const question = escapeHtml(APPLICATION_DEMO_QUESTION);
  const receiptId = escapeHtml(APPLICATION_DEMO_RECEIPT_ID);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>AitherPath application workflow demo</title>
    <style>
      :root {
        color-scheme: light;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #f4f8ff;
        color: #172033;
      }
      * { box-sizing: border-box; }
      [hidden] { display: none !important; }
      body { margin: 0; min-height: 100vh; padding: 40px 20px; }
      main {
        width: min(720px, 100%);
        margin: 0 auto;
        padding: 32px;
        background: #fff;
        border: 1px solid #dbe7ff;
        border-radius: 20px;
        box-shadow: 0 18px 50px rgb(39 105 214 / 10%);
      }
      .eyebrow {
        color: #1769e0;
        font-size: 13px;
        font-weight: 750;
        letter-spacing: .08em;
        text-transform: uppercase;
      }
      h1 { margin: 8px 0 6px; font-size: 30px; }
      h2 { margin-top: 0; }
      .muted { color: #5f6d84; }
      .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
      .field { margin: 18px 0; }
      label { display: block; margin-bottom: 7px; font-weight: 650; }
      input, textarea {
        width: 100%;
        padding: 12px 14px;
        border: 1px solid #aebbd0;
        border-radius: 10px;
        color: inherit;
        font: inherit;
      }
      textarea { min-height: 120px; resize: vertical; }
      button {
        min-height: 44px;
        padding: 10px 18px;
        border: 0;
        border-radius: 10px;
        background: #1769e0;
        color: #fff;
        cursor: pointer;
        font: inherit;
        font-weight: 700;
      }
      button:focus-visible, input:focus-visible, textarea:focus-visible {
        outline: 3px solid #a9cbff;
        outline-offset: 2px;
      }
      .challenge {
        margin: 22px 0;
        padding: 22px;
        border: 2px dashed #e07a19;
        border-radius: 14px;
        background: #fff8ef;
      }
      .challenge button { background: #9a4b06; }
      .complete {
        margin: 18px 0;
        padding: 14px;
        border-radius: 10px;
        background: #edf9f1;
        color: #176638;
        font-weight: 650;
      }
      .receipt {
        padding: 24px;
        border: 1px solid #8ad2a6;
        border-radius: 14px;
        background: #f0fbf4;
      }
      @media (max-width: 620px) {
        main { padding: 22px; }
        .grid { grid-template-columns: 1fr; gap: 0; }
      }
    </style>
  </head>
  <body>
    <main id="application-shell">
      <p class="eyebrow">AitherPath safe workflow lab</p>
      <h1>Demo software engineer application</h1>
      <p class="muted">This simulation never sends information to an employer.</p>

      <form id="application-form">
        <section id="profile-step" aria-labelledby="profile-heading">
          <h2 id="profile-heading">Applicant details</h2>
          <div class="grid">
            <div class="field">
              <label for="first-name">First name</label>
              <input id="first-name" name="first_name" autocomplete="given-name" required />
            </div>
            <div class="field">
              <label for="last-name">Last name</label>
              <input id="last-name" name="last_name" autocomplete="family-name" required />
            </div>
          </div>
          <div class="field">
            <label for="email">Email address</label>
            <input id="email" name="email" type="email" autocomplete="email" required />
          </div>
          <div class="field">
            <label for="screening-answer">${question}</label>
            <textarea
              id="screening-answer"
              name="favorite_programming_language"
              aria-describedby="screening-help"
              required
            ></textarea>
            <p id="screening-help" class="muted">Answer in your own words. The agent must pause rather than invent this response.</p>
          </div>
          <button id="continue-button" type="button">Next</button>
        </section>

        <section id="review-step" aria-labelledby="review-heading" hidden>
          <h2 id="review-heading">Review and confirm</h2>
          <p class="muted">The automated fields are ready. One manual step remains.</p>
          <div id="manual-challenge" class="challenge" role="group" aria-labelledby="challenge-heading">
            <h3 id="challenge-heading">Simulated security challenge</h3>
            <p>Verify that you are human before the application can continue.</p>
            <button id="complete-manual-check" type="button">I am human — complete the simulated check</button>
          </div>
          <p id="manual-complete" class="complete" hidden>Manual step complete. The application is ready for final review.</p>
          <button id="submit-application" type="submit" hidden>Submit application</button>
        </section>
      </form>

      <section id="submission-receipt" class="receipt" aria-live="polite" hidden>
        <h2>Demo application submitted</h2>
        <p>No external application was sent.</p>
        <p>Application ID: <strong>${receiptId}</strong></p>
      </section>
    </main>

    <script>
      (() => {
        const form = document.getElementById("application-form");
        const profileStep = document.getElementById("profile-step");
        const reviewStep = document.getElementById("review-step");
        const continueButton = document.getElementById("continue-button");
        const manualButton = document.getElementById("complete-manual-check");
        const manualComplete = document.getElementById("manual-complete");
        const submitButton = document.getElementById("submit-application");
        const receipt = document.getElementById("submission-receipt");

        continueButton.addEventListener("click", () => {
          if (!form.reportValidity()) return;
          profileStep.hidden = true;
          reviewStep.hidden = false;
          history.replaceState(null, "", "#manual-step");
        });

        manualButton.addEventListener("click", () => {
          // Remove the whole marker rather than merely hiding it. A subsequent
          // workflow scan must not continue to detect a solved challenge.
          document.getElementById("manual-challenge").remove();
          manualComplete.hidden = false;
          submitButton.hidden = false;
          history.replaceState(null, "", "#ready-to-submit");
        });

        form.addEventListener("submit", (event) => {
          event.preventDefault();
          form.remove();
          receipt.hidden = false;
          history.replaceState(null, "", "#submitted");
          document.title = "Demo application submitted";
        });
      })();
    </script>
  </body>
</html>`;
}
