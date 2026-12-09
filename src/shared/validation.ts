import type { ZodError } from 'zod';

export interface FieldIssue {
  /** Dotted path, e.g. "strategy.shot.distance". */
  path: string;
  message: string;
}

/** Turns validation errors into short notes a trader understands. */
export function toFieldIssues(error: ZodError): FieldIssue[] {
  return error.issues.map((issue) => {
    let { message } = issue;
    // Messages written for a specific rule do not start with zod's generic wording.
    if (/^(Invalid input|Too small|Too big)/.test(message)) {
      if (issue.code === 'too_small') {
        const least = Number(issue.minimum);
        if (issue.origin === 'array') message = `Add at least ${least}`;
        else message = issue.inclusive ? `At least ${least}` : `Must be more than ${least}`;
      } else if (issue.code === 'too_big') {
        message = `At most ${Number(issue.maximum)}`;
      } else if (issue.code === 'invalid_type' && issue.expected === 'number') {
        message = 'Enter a number';
      }
    }
    return { path: issue.path.join('.'), message };
  });
}
