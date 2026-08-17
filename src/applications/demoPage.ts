/**
 * Stable values used by the human-in-the-loop demonstration.
 *
 * The page is intentionally self-contained and never sends data to an
 * external service. It gives the application workflow a deterministic form
 * on which to exercise semantic controls, repeatable resume sections, an
 * unknown screening question, a manual checkpoint, and final approval.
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
        width: min(820px, 100%);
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
      h2 { margin: 30px 0 8px; }
      h3 { margin: 0 0 14px; }
      .muted { color: #5f6d84; }
      .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
      .field { margin: 18px 0; }
      label, .group-label { display: block; margin-bottom: 7px; font-weight: 650; }
      input, textarea, select, .combobox-trigger {
        width: 100%;
        min-height: 44px;
        padding: 12px 14px;
        border: 1px solid #aebbd0;
        border-radius: 10px;
        background: #fff;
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
      button.secondary {
        border: 1px solid #8bb6f2;
        background: #eef5ff;
        color: #1556ad;
      }
      button:focus-visible, input:focus-visible, textarea:focus-visible,
      select:focus-visible, [role="option"]:focus-visible {
        outline: 3px solid #a9cbff;
        outline-offset: 2px;
      }
      fieldset {
        margin: 18px 0;
        padding: 20px;
        border: 1px solid #cfdaeb;
        border-radius: 14px;
      }
      legend { padding: 0 8px; font-weight: 750; }
      .choice-row { display: flex; flex-wrap: wrap; gap: 14px 22px; }
      .choice-row label { display: inline-flex; gap: 8px; align-items: center; margin: 0; }
      .choice-row input { width: 18px; min-height: 18px; margin: 0; }
      .combobox { position: relative; }
      .combobox-trigger {
        display: flex;
        justify-content: space-between;
        align-items: center;
        text-align: left;
        font-weight: 500;
      }
      .combobox-trigger::after { content: "▾"; color: #48627f; }
      .listbox {
        position: absolute;
        z-index: 10;
        width: 100%;
        max-height: 230px;
        margin: 6px 0 0;
        padding: 6px;
        overflow: auto;
        border: 1px solid #aebbd0;
        border-radius: 10px;
        background: #fff;
        box-shadow: 0 12px 30px rgb(39 72 114 / 18%);
        list-style: none;
      }
      [role="option"] {
        padding: 10px 12px;
        border-radius: 7px;
        cursor: pointer;
      }
      [role="option"]:hover, [role="option"][aria-selected="true"] {
        background: #e8f2ff;
        color: #124e9d;
      }
      .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
      .chip {
        display: inline-flex;
        gap: 7px;
        align-items: center;
        padding: 6px 9px;
        border-radius: 999px;
        background: #e8f2ff;
        color: #124e9d;
        font-size: 14px;
        font-weight: 650;
      }
      .chip button {
        min-height: 22px;
        padding: 0 4px;
        background: transparent;
        color: inherit;
      }
      .repeatable-list { display: grid; gap: 16px; }
      .repeatable-item { margin: 0; background: #fbfdff; }
      .repeatable-meta { margin: -2px 0 12px; color: #5f6d84; font-size: 13px; }
      .error { color: #a12622; font-weight: 650; }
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
    <main id="application-shell" data-test="application-shell">
      <p class="eyebrow">AitherPath safe workflow lab</p>
      <h1>Demo software engineer application</h1>
      <p class="muted">This simulation never sends information to an employer.</p>

      <form id="application-form" data-test="application-form">
        <section id="profile-step" data-test="profile-step" aria-labelledby="profile-heading">
          <h2 id="profile-heading">Applicant details</h2>
          <div class="grid">
            <div class="field">
              <label for="first-name">First name</label>
              <input id="first-name" data-test="first-name" name="first_name" autocomplete="given-name" required />
            </div>
            <div class="field">
              <label for="last-name">Last name</label>
              <input id="last-name" data-test="last-name" name="last_name" autocomplete="family-name" required />
            </div>
          </div>
          <div class="grid">
            <div class="field">
              <label for="email">Email address</label>
              <input id="email" data-test="email" name="email" type="email" autocomplete="email" required />
            </div>
            <div class="field">
              <label for="available-date">Earliest available date</label>
              <input id="available-date" data-test="available-date" name="available_date" type="date" required />
            </div>
          </div>

          <div class="field combobox" data-test="work-mode-control" data-control-kind="combobox">
            <span id="work-mode-label" class="group-label">Preferred work arrangement</span>
            <button
              id="work-mode-combobox"
              data-test="work-mode-combobox"
              class="combobox-trigger"
              type="button"
              role="combobox"
              aria-labelledby="work-mode-label work-mode-display"
              aria-controls="work-mode-listbox"
              aria-haspopup="listbox"
              aria-expanded="false"
              aria-required="true"
            ><span id="work-mode-display">Select an arrangement</span></button>
            <ul
              id="work-mode-listbox"
              data-test="work-mode-listbox"
              class="listbox"
              role="listbox"
              aria-labelledby="work-mode-label"
              hidden
            >
              <li role="option" tabindex="-1" data-test="work-mode-option-remote" data-value="remote" aria-selected="false">Remote</li>
              <li role="option" tabindex="-1" data-test="work-mode-option-hybrid" data-value="hybrid" aria-selected="false">Hybrid</li>
              <li role="option" tabindex="-1" data-test="work-mode-option-onsite" data-value="onsite" aria-selected="false">On-site</li>
            </ul>
            <input id="work-mode-value" data-test="work-mode-value" name="work_arrangement" type="hidden" required />
          </div>

          <div class="field combobox" data-test="skills-control" data-control-kind="multiselect">
            <span id="skills-label" class="group-label">Core skills</span>
            <button
              id="skills-combobox"
              data-test="skills-combobox"
              class="combobox-trigger"
              type="button"
              role="combobox"
              aria-labelledby="skills-label skills-display"
              aria-controls="skills-listbox"
              aria-haspopup="listbox"
              aria-expanded="false"
              aria-required="true"
              data-multiselect="true"
            ><span id="skills-display">Select one or more skills</span></button>
            <ul
              id="skills-listbox"
              data-test="skills-listbox"
              class="listbox"
              role="listbox"
              aria-labelledby="skills-label"
              aria-multiselectable="true"
              hidden
            >
              <li role="option" tabindex="-1" data-test="skill-option-typescript" data-value="TypeScript" aria-selected="false">TypeScript</li>
              <li role="option" tabindex="-1" data-test="skill-option-java" data-value="Java" aria-selected="false">Java</li>
              <li role="option" tabindex="-1" data-test="skill-option-python" data-value="Python" aria-selected="false">Python</li>
              <li role="option" tabindex="-1" data-test="skill-option-cloudflare" data-value="Cloudflare Workers" aria-selected="false">Cloudflare Workers</li>
            </ul>
            <div id="skills-chips" data-test="skills-chips" class="chips" aria-live="polite"></div>
            <input id="skills-value" data-test="skills-value" name="skills" type="hidden" required />
          </div>
          <p id="custom-control-error" data-test="custom-control-error" class="error" role="alert" hidden></p>

          <fieldset data-test="work-authorization-group">
            <legend>Are you authorized to work in the United States?</legend>
            <div class="choice-row">
              <label for="work-authorized-yes"><input id="work-authorized-yes" data-test="work-authorized-yes" name="work_authorized" type="radio" value="yes" required /> Yes</label>
              <label for="work-authorized-no"><input id="work-authorized-no" data-test="work-authorized-no" name="work_authorized" type="radio" value="no" /> No</label>
            </div>
          </fieldset>

          <fieldset data-test="preferences-group">
            <legend>Application preferences</legend>
            <div class="choice-row">
              <label for="relocation"><input id="relocation" data-test="relocation" name="willing_to_relocate" type="checkbox" /> Willing to relocate</label>
              <label for="sponsorship"><input id="sponsorship" data-test="sponsorship" name="needs_sponsorship" type="checkbox" /> Needs visa sponsorship</label>
            </div>
          </fieldset>

          <section data-test="experience-section" aria-labelledby="experience-heading">
            <h2 id="experience-heading">Work experience</h2>
            <p id="experience-count" data-test="experience-count" class="muted" aria-live="polite"></p>
            <div
              id="experience-list"
              data-test="experience-list"
              class="repeatable-list"
              data-repeatable-section="experience"
              data-item-count="0"
            ></div>
            <button
              id="add-experience"
              data-test="add-experience"
              data-repeatable-add="experience"
              class="secondary"
              type="button"
              aria-controls="experience-list"
            >Add another experience</button>
          </section>

          <section data-test="education-section" aria-labelledby="education-heading">
            <h2 id="education-heading">Education</h2>
            <p id="education-count" data-test="education-count" class="muted" aria-live="polite"></p>
            <div
              id="education-list"
              data-test="education-list"
              class="repeatable-list"
              data-repeatable-section="education"
              data-item-count="0"
            ></div>
            <button
              id="add-education"
              data-test="add-education"
              data-repeatable-add="education"
              class="secondary"
              type="button"
              aria-controls="education-list"
            >Add another education</button>
          </section>

          <div class="field">
            <label for="screening-answer">${question}</label>
            <textarea
              id="screening-answer"
              data-test="screening-answer"
              name="favorite_programming_language"
              aria-describedby="screening-help"
              required
            ></textarea>
            <p id="screening-help" class="muted">Answer in your own words. The agent must pause rather than invent this response.</p>
          </div>
          <button id="continue-button" data-test="continue-button" type="button">Next</button>
        </section>

        <section id="review-step" data-test="review-step" aria-labelledby="review-heading" hidden>
          <h2 id="review-heading">Review and confirm</h2>
          <p class="muted">The automated fields are ready. One manual step remains.</p>
          <div id="manual-challenge" data-test="manual-challenge" class="challenge" role="group" aria-labelledby="challenge-heading">
            <h3 id="challenge-heading">Simulated security challenge</h3>
            <p>Verify that you are human before the application can continue.</p>
            <button id="complete-manual-check" data-test="complete-manual-check" type="button">I am human — complete the simulated check</button>
          </div>
          <p id="manual-complete" data-test="manual-complete" class="complete" hidden>Manual step complete. The application is ready for final review.</p>
          <button id="submit-application" data-test="submit-application" type="submit" disabled hidden>Submit application</button>
        </section>
      </form>

      <section id="submission-receipt" data-test="submission-receipt" class="receipt" aria-live="polite" hidden>
        <h2>Demo application submitted</h2>
        <p>No external application was sent.</p>
        <p>Application ID: <strong>${receiptId}</strong></p>
      </section>

      <template id="experience-template">
        <fieldset
          class="repeatable-item"
          data-test="experience-__INDEX__"
          data-repeatable-item="experience"
          data-item-index="__INDEX__"
        >
          <legend>Experience <span data-repeatable-number>__NUMBER__</span></legend>
          <p class="repeatable-meta">Repeatable ATS section</p>
          <div class="grid">
            <div class="field">
              <label for="experience-__INDEX__-company">Company</label>
              <input id="experience-__INDEX__-company" data-test="experience-__INDEX__-company" name="experience[__INDEX__][company]" autocomplete="organization" required />
            </div>
            <div class="field">
              <label for="experience-__INDEX__-title">Job title</label>
              <input id="experience-__INDEX__-title" data-test="experience-__INDEX__-title" name="experience[__INDEX__][title]" autocomplete="organization-title" required />
            </div>
          </div>
          <div class="grid">
            <div class="field">
              <label for="experience-__INDEX__-start-date">Start date</label>
              <input id="experience-__INDEX__-start-date" data-test="experience-__INDEX__-start-date" name="experience[__INDEX__][start_date]" type="date" required />
            </div>
            <div class="field">
              <label for="experience-__INDEX__-end-date">End date</label>
              <input id="experience-__INDEX__-end-date" data-test="experience-__INDEX__-end-date" name="experience[__INDEX__][end_date]" type="date" />
            </div>
          </div>
          <div class="choice-row">
            <label for="experience-__INDEX__-current"><input id="experience-__INDEX__-current" data-test="experience-__INDEX__-current" name="experience[__INDEX__][current]" type="checkbox" /> I currently work here</label>
          </div>
        </fieldset>
      </template>

      <template id="education-template">
        <fieldset
          class="repeatable-item"
          data-test="education-__INDEX__"
          data-repeatable-item="education"
          data-item-index="__INDEX__"
        >
          <legend>Education <span data-repeatable-number>__NUMBER__</span></legend>
          <p class="repeatable-meta">Repeatable ATS section</p>
          <div class="grid">
            <div class="field">
              <label for="education-__INDEX__-school">School</label>
              <input id="education-__INDEX__-school" data-test="education-__INDEX__-school" name="education[__INDEX__][school]" autocomplete="organization" required />
            </div>
            <div class="field">
              <label for="education-__INDEX__-degree">Degree</label>
              <input id="education-__INDEX__-degree" data-test="education-__INDEX__-degree" name="education[__INDEX__][degree]" required />
            </div>
          </div>
          <div class="grid">
            <div class="field">
              <label for="education-__INDEX__-start-date">Start date</label>
              <input id="education-__INDEX__-start-date" data-test="education-__INDEX__-start-date" name="education[__INDEX__][start_date]" type="date" required />
            </div>
            <div class="field">
              <label for="education-__INDEX__-end-date">Graduation date</label>
              <input id="education-__INDEX__-end-date" data-test="education-__INDEX__-end-date" name="education[__INDEX__][end_date]" type="date" />
            </div>
          </div>
        </fieldset>
      </template>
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
        const customControlError = document.getElementById("custom-control-error");

        const repeatables = {
          experience: {
            list: document.getElementById("experience-list"),
            template: document.getElementById("experience-template"),
            count: document.getElementById("experience-count")
          },
          education: {
            list: document.getElementById("education-list"),
            template: document.getElementById("education-template"),
            count: document.getElementById("education-count")
          }
        };

        const appendRepeatable = (kind) => {
          const definition = repeatables[kind];
          const index = Number(definition.list.dataset.itemCount || "0");
          const html = definition.template.innerHTML
            .split("__INDEX__").join(String(index))
            .split("__NUMBER__").join(String(index + 1));
          definition.list.insertAdjacentHTML("beforeend", html);
          definition.list.dataset.itemCount = String(index + 1);
          definition.count.textContent = String(index + 1) + (index === 0 ? " entry" : " entries");
          definition.list
            .querySelector('[data-repeatable-item="' + kind + '"][data-item-index="' + index + '"] input')
            ?.focus();
        };

        document.querySelectorAll("[data-repeatable-add]").forEach((button) => {
          button.addEventListener("click", () => appendRepeatable(button.dataset.repeatableAdd));
        });
        appendRepeatable("experience");
        appendRepeatable("education");

        const setupSingleSelect = () => {
          const trigger = document.getElementById("work-mode-combobox");
          const listbox = document.getElementById("work-mode-listbox");
          const display = document.getElementById("work-mode-display");
          const value = document.getElementById("work-mode-value");
          trigger.addEventListener("click", () => {
            const open = trigger.getAttribute("aria-expanded") === "true";
            trigger.setAttribute("aria-expanded", String(!open));
            listbox.hidden = open;
            if (!open) listbox.querySelector('[role="option"]')?.focus();
          });
          listbox.querySelectorAll('[role="option"]').forEach((option) => {
            option.addEventListener("click", () => {
              listbox.querySelectorAll('[role="option"]').forEach((candidate) =>
                candidate.setAttribute("aria-selected", String(candidate === option))
              );
              value.value = option.dataset.value;
              display.textContent = option.textContent;
              trigger.setAttribute("aria-invalid", "false");
              trigger.setAttribute("aria-expanded", "false");
              listbox.hidden = true;
              trigger.focus();
            });
          });
        };

        const setupMultiSelect = () => {
          const trigger = document.getElementById("skills-combobox");
          const listbox = document.getElementById("skills-listbox");
          const display = document.getElementById("skills-display");
          const chips = document.getElementById("skills-chips");
          const value = document.getElementById("skills-value");
          const selected = new Set();

          const render = () => {
            value.value = Array.from(selected).join(", ");
            display.textContent = selected.size
              ? String(selected.size) + " skills selected"
              : "Select one or more skills";
            chips.replaceChildren();
            selected.forEach((skill) => {
              const chip = document.createElement("span");
              chip.className = "chip";
              chip.dataset.test = "skill-chip-" + skill.toLowerCase().replace(/[^a-z0-9]+/g, "-");
              chip.textContent = skill;
              const remove = document.createElement("button");
              remove.type = "button";
              remove.setAttribute("aria-label", "Remove " + skill);
              remove.textContent = "×";
              remove.addEventListener("click", () => {
                selected.delete(skill);
                const option = Array.from(listbox.querySelectorAll('[role="option"]'))
                  .find((candidate) => candidate.dataset.value === skill);
                option?.setAttribute("aria-selected", "false");
                render();
              });
              chip.append(remove);
              chips.append(chip);
            });
          };

          trigger.addEventListener("click", () => {
            const open = trigger.getAttribute("aria-expanded") === "true";
            trigger.setAttribute("aria-expanded", String(!open));
            listbox.hidden = open;
            if (!open) listbox.querySelector('[role="option"]')?.focus();
          });
          listbox.querySelectorAll('[role="option"]').forEach((option) => {
            option.addEventListener("click", () => {
              const skill = option.dataset.value;
              if (selected.has(skill)) selected.delete(skill);
              else selected.add(skill);
              option.setAttribute("aria-selected", String(selected.has(skill)));
              trigger.setAttribute("aria-invalid", String(selected.size === 0));
              render();
            });
          });
        };

        setupSingleSelect();
        setupMultiSelect();

        document.addEventListener("keydown", (event) => {
          if (event.key !== "Escape") return;
          document.querySelectorAll('[role="combobox"][aria-expanded="true"]').forEach((trigger) => {
            trigger.setAttribute("aria-expanded", "false");
            document.getElementById(trigger.getAttribute("aria-controls"))?.setAttribute("hidden", "");
          });
        });

        const validateCustomControls = () => {
          const requiredControls = [
            {
              trigger: document.getElementById("work-mode-combobox"),
              value: document.getElementById("work-mode-value"),
              label: "Preferred work arrangement"
            },
            {
              trigger: document.getElementById("skills-combobox"),
              value: document.getElementById("skills-value"),
              label: "Core skills"
            }
          ];
          const missing = requiredControls.filter((control) => !control.value.value.trim());
          requiredControls.forEach((control) =>
            control.trigger.setAttribute("aria-invalid", String(missing.includes(control)))
          );
          if (missing.length === 0) {
            customControlError.hidden = true;
            customControlError.textContent = "";
            return true;
          }
          customControlError.textContent = "Select a value for: " + missing.map((control) => control.label).join(", ") + ".";
          customControlError.hidden = false;
          missing[0].trigger.focus();
          return false;
        };

        continueButton.addEventListener("click", () => {
          if (!validateCustomControls()) return;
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
          manualComplete.dataset.completed = "true";
          submitButton.disabled = false;
          submitButton.hidden = false;
          history.replaceState(null, "", "#ready-to-submit");
        });

        form.addEventListener("submit", (event) => {
          event.preventDefault();
          if (manualComplete.dataset.completed !== "true") return;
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
