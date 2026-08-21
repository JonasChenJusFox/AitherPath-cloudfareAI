import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./server.ts", import.meta.url), "utf8");

function section(start: string, end: string) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

describe("legacy resume language migration safety", () => {
  it("records a version and an opaque one-attempt state without raw errors", () => {
    const tables = section(
      "private ensureWeek3Tables",
      "private applicationRow"
    );

    expect(tables).toContain("language_analysis_version");
    expect(tables).toContain("resume_language_migrations");
    expect(tables).toContain("migration_key TEXT PRIMARY KEY");
    expect(tables).toContain("status TEXT NOT NULL");
    expect(tables).not.toContain("migration_error");
  });

  it("does not mark a profile current when language analysis is absent", () => {
    const storage = section(
      "private writeResumeProfileRowLocal",
      "private getResumeFileLocal"
    );

    expect(storage).toContain(
      "resumeLanguageAnalysisVersionForProfile(profile)"
    );
    expect(storage).not.toContain(
      "${CURRENT_RESUME_LANGUAGE_ANALYSIS_VERSION}"
    );
  });

  it("bounds parsing and verifies the profile and PDF snapshot before saving", () => {
    const migration = section(
      "private async maybeMigrateSavedResumeLanguages",
      "private async createRecommendedApplicationRun"
    );

    expect(migration).toContain("AbortSignal.timeout(");
    expect(migration).toContain("awaitResumeMigrationOperation(");
    expect(migration).toContain("sha256ArrayBufferHex(pdfBuffer)");
    expect(migration).toContain(
      "hasMatchingResumeMigrationIdentity(snapshot.profile, reparsed)"
    );
    expect(
      migration.indexOf("hasMatchingResumeMigrationIdentity")
    ).toBeLessThan(migration.indexOf("mergeMigratedResumeLanguages"));
    expect(migration).toContain("latest.profileJson !== snapshot.profileJson");
    expect(migration).toContain("latest.updatedAt !== snapshot.updatedAt");
    expect(migration).toContain("latestFile.key !== resumeFile.key");
    expect(migration).toContain(
      "latestFile.contentHash !== resumeFile.contentHash"
    );
    expect(migration).toContain(
      "latestFile.updatedAt !== resumeFile.updatedAt"
    );
    expect(migration).toContain("this.ctx.storage.transactionSync");
    expect(migration.indexOf("writeResumeProfileRowLocal")).toBeLessThan(
      migration.indexOf('status = ${"complete"}')
    );
    expect(migration).not.toContain("error.message");
    expect(migration).not.toContain("JSON.stringify(error)");
  });

  it("publishes a versioned PDF before atomically switching the saved snapshot", () => {
    const storage = section(
      "private async stageResumePdfLocal",
      "private resumeOwnerName"
    );
    const commit = section(
      "private commitParsedResumeSnapshotLocal",
      "private resumeOwnerName"
    );
    const upload = section(
      'url.pathname === "/internal/week3/resume/parse"',
      'console.error("Resume parsing failed"'
    );

    expect(storage).toContain("/resumes/${contentHash}.pdf");
    expect(storage).not.toContain("${ownerHash}/resume.pdf");
    expect(storage.indexOf("RESUME_FILES.put")).toBeLessThan(
      storage.indexOf("private commitParsedResumeSnapshotLocal")
    );
    expect(commit).toContain("this.ctx.storage.transactionSync");
    expect(commit).toContain("writeResumeProfileRowLocal");
    expect(commit).toContain("INSERT OR REPLACE INTO resume_files");
    expect(upload.indexOf("stageResumePdfLocal")).toBeLessThan(
      upload.indexOf("commitParsedResumeSnapshotLocal")
    );
    expect(upload.indexOf("commitParsedResumeSnapshotLocal")).toBeLessThan(
      upload.indexOf("indexResumeProfile")
    );
    expect(upload).not.toContain("saveSharedResumeProfile");
  });

  it("never migrates an existing run and revalidates a recommended hash", () => {
    const recommended = section(
      "private async createRecommendedApplicationRun",
      "private async createDirectApplicationRun"
    );
    const direct = section(
      "private async createDirectApplicationRun",
      "private async createDemoApplicationRun"
    );

    expect(recommended.indexOf("activeApplicationForUrl")).toBeLessThan(
      recommended.indexOf("maybeMigrateSavedResumeLanguages")
    );
    expect(
      recommended.indexOf("maybeMigrateSavedResumeLanguages")
    ).toBeLessThan(
      recommended.indexOf("assertEvaluationPolicy(migratedResumeHash)")
    );
    expect(recommended.lastIndexOf("activeApplicationForUrl")).toBeGreaterThan(
      recommended.indexOf("assertEvaluationPolicy(finalResumeHash)")
    );
    expect(direct.indexOf("activeApplicationForUrl")).toBeLessThan(
      direct.indexOf("maybeMigrateSavedResumeLanguages")
    );
    expect(direct.lastIndexOf("activeApplicationForUrl")).toBeGreaterThan(
      direct.indexOf("resolveJobPostingFromUrl")
    );
  });

  it("keeps migration out of workflow start and retry paths", () => {
    const workflowStart = section(
      "async startApplicationWorkflow",
      "private async approveApplication"
    );
    const retry = section(
      "private async retryApplication",
      "private async applicationTakeover"
    );

    expect(workflowStart).not.toContain("maybeMigrateSavedResumeLanguages");
    expect(retry).not.toContain("maybeMigrateSavedResumeLanguages");
  });
});
