/**
 * Fix hints: one sentence saying what to change, for each problem `factory validate` reports.
 *
 * The message says what is wrong; the hint says what to do about it. A coding agent that edits
 * `.factory/` reads the hint from `validate --json` and applies it (skills/factory-config). A
 * check that knows more than this table does (the names that exist, say) sets `hint` itself when
 * it reports; this table covers the rest by `code` and, for `schema` problems, by keyword.
 */
import type { Problem } from "./problems.ts";

const quote = (v: unknown) => JSON.stringify(v);

const TYPE_WORDS: Record<string, string> = {
  string: "a string",
  integer: "an integer",
  number: "a number",
  boolean: "true or false",
  array: "a list",
  object: "a mapping",
  null: "null",
};

const SCHEMA_DIR = "`factory schemas` writes the schemas to .factory/.schemas/";

function schemaHint(p: Problem): string {
  const params = p.params ?? {};
  switch (p.keyword) {
    case "required":
      return `Add \`${String(params.missingProperty)}:\` to this mapping.`;
    case "dependentRequired":
      return `Add \`${String(params.missingProperty)}:\`, or remove \`${String(params.property)}:\`.`;
    case "additionalProperties":
    case "unevaluatedProperties":
    case "false schema": {
      const meant = /did you mean ("(?:[^"\\]|\\.)*")\?/.exec(p.message)?.[1];
      return meant
        ? `Rename the property to ${meant}.`
        : "Remove this property, or move it to the mapping it belongs to; this kind has no such field here.";
    }
    case "propertyNames":
      return "Rename the key so it matches the pattern in the message.";
    case "enum":
      return Array.isArray(params.allowedValues)
        ? `Replace the value with one of: ${params.allowedValues.map(quote).join(", ")}.`
        : "Replace the value with one of the allowed values.";
    case "const":
      return `Set the value to ${quote(params.allowedValue)}.`;
    case "type": {
      const want = String(params.type)
        .split(",")
        .map((t) => TYPE_WORDS[t] ?? t)
        .join(" or ");
      return `Change the value to ${want}.`;
    }
    case "pattern":
      return "Rewrite the value so it matches the pattern in the message.";
    case "format":
      return `Rewrite the value as a valid ${String(params.format)}.`;
    case "minimum":
    case "maximum":
    case "exclusiveMinimum":
    case "exclusiveMaximum":
      return `Change the number so it is ${String(params.comparison)} ${String(params.limit)}.`;
    case "minItems":
    case "minProperties":
    case "minLength":
      return "Add the missing content, or remove the field if it is optional.";
    case "maxItems":
    case "maxLength":
      return "Shorten the value to the limit in the message.";
    case "uniqueItems":
      return "Delete the repeated item.";
    case "oneOf":
      return p.message.startsWith("set exactly one of")
        ? "Keep exactly one of the listed properties and remove the others."
        : "Fix the other problems reported at this position; this one follows from them.";
    case "contains":
      return "Add the entry the message describes, and make sure there is only as many as it allows.";
    case "not":
      return p.message.startsWith("can't set")
        ? "Remove one of the listed properties."
        : "Remove or change this value; it isn't allowed at this position.";
    default:
      return `Change the value so it fits the schema for this kind (${SCHEMA_DIR}).`;
  }
}

const BY_CODE: Record<string, string> = {
  "yaml-syntax":
    "Fix the YAML at this position (indentation, quotes, brackets). Nothing else in the file is checked until it parses.",
  "duplicate-key": "Keep one of the two keys and delete the other.",
  "unknown-kind":
    "Set `kind:` to the kind this location holds (factory.yaml: Factory, workflows/: WorkflowTemplate, gates/: Gate, approvals/: ApprovalPolicy, profiles/: TaskProfile, runners/: Runner, pools/: Pool).",
  "kind-mismatch": "Move the file to the directory for its kind, or change `kind:` to match.",
  "duplicate-name":
    "Rename one of the two (its metadata.name and its file), or delete the duplicate.",
  "name-filename-mismatch": "Rename the file to `<metadata.name>.yaml`, or change metadata.name.",
  "duplicate-stage-id": "Give this stage an id no other stage in the workflow uses.",
  "extends-invalid": "Write `extends:` as name@version, for example dev.issue-to-pr@7.",
  "extends-cycle":
    "Remove one `extends:` in the chain, so it ends at a template that extends nothing.",
  "extends-unresolved":
    "Add the base template to .factory/workflows/, or correct its name and version. Until it resolves, the gates, stages and approvals it would provide aren't checked.",
  "overlay-incomplete":
    "Add `kind:` (it is new in this overlay), or correct the name so it matches the one in the base template.",
  "overlay-remove-missing": "Delete the entry from `remove`, or correct its name.",
  "overlay-add-duplicate": "Delete the entry from `add`; the base already has it.",
  "missing-rubric":
    "Create the rubric file, or correct the path (it is relative to .factory/, such as rubrics/code.md).",
  "missing-paths-file":
    "Create the paths file, or correct `paths_file:` (it is relative to .factory/, such as policy/protected-paths.txt).",
  "invalid-paths-file":
    "Point `paths_file:` at a regular file inside .factory/ (not a symlink, not a path that leaves .factory/).",
  "invalid-paths-glob":
    "Fix the glob on the named line of the paths file: one glob per line, relative to the repository root, with no spaces.",
  "empty-paths-file":
    "Add at least one glob to the paths file (one per line), or set inline `paths:` on the gate.",
  "cel-error":
    'Fix the expression. Only the variables in scope at this position can be read, and CEL doesn\'t mix int and double (see the note in the message, and "CEL scopes" in packages/cli/README.md).',
  "cel-not-type-checked": "Nothing to change: the CEL checker in use is a stub.",
  "unrecognized-file":
    "Move the file into a directory `factory validate` reads (workflows, gates, approvals, profiles, runners, pools), or delete it.",
  "no-factory-dir": "Run `factory init` (or `factory init --verify-only`) in the repository root.",
  "missing-factory-yaml": "Create .factory/factory.yaml; `factory init` writes one.",
};

/** The fix hint for a problem, or undefined when there is nothing useful to say. */
export function hintFor(p: Problem): string | undefined {
  if (p.hint !== undefined) return p.hint;
  if (p.code === "schema") return schemaHint(p);
  return BY_CODE[p.code];
}

/**
 * The hint for a name that resolves to nothing: the closest name that exists, when there is one
 * within a typo's distance, otherwise the names that do exist.
 */
export function nameHint(what: string, value: string, known: Iterable<string>): string {
  const names = [...known].sort();
  if (names.length === 0) return `No ${what} is defined yet; define ${quote(value)} first.`;
  const many = what.endsWith("y") ? `${what.slice(0, -1)}ies` : `${what}s`;
  return `Use one of the ${many} that exist: ${names
    .slice(0, 12)
    .map(quote)
    .join(", ")}${names.length > 12 ? ", …" : ""}; or define ${quote(value)}.`;
}
