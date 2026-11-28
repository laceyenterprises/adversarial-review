import assert from 'node:assert/strict';
import test from 'node:test';
import { publicationPushDiagnostic, publicationPushDiagnosticText } from '../src/remediation-publication-diagnostics.mjs';

test('publication diagnostic text is empty when options are omitted', () => {
  assert.equal(publicationPushDiagnosticText(), '');
  assert.equal(publicationPushDiagnosticText(undefined), '');
  assert.equal(publicationPushDiagnosticText({}), '');
});

for (const statusField of ['status', 'statusCode']) {
  for (const status of [1, 128, 399, 600]) {
    for (const [httpStatus, authRefusal] of [[401, 'authentication'], [403, 'permission']]) {
      test(`${statusField} ${status} does not mask stderr HTTP ${httpStatus}`, () => {
        const diagnostic = publicationPushDiagnostic({
          [statusField]: status, exitCode: 128, stderr: `fatal: HTTP ${httpStatus}`,
        });
        assert.equal(diagnostic.httpStatus, httpStatus);
        assert.equal(diagnostic.authRefusal, authRefusal);
        assert.equal(diagnostic.pushExitCode, 128);
        assert.match(publicationPushDiagnosticText(diagnostic), new RegExp(`GitHub HTTP ${httpStatus}\\.`));
      });
    }
  }
  for (const status of [400, 401, 403, 599]) {
    test(`${statusField} HTTP ${status} takes precedence over stderr`, () => {
      const diagnostic = publicationPushDiagnostic({ [statusField]: status, stderr: 'fatal: HTTP 500' });
      assert.equal(diagnostic.httpStatus, status);
    });
  }
}
