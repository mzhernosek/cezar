import type { WorkflowDef, WorkflowStepDef } from './types.ts';

/**
 * Stack task templates (TASK-105 / FR-102 stack profiles): built-in workflows that
 * pair a bundled `stack-*` skill with a verify check. Profiles sit on top of the
 * existing YAML/Skills catalog — no separate projectProfile schema.
 *
 * Verify commands always probe required tools first and print a clear
 * `Missing tool: …` line on stderr (exit 127). Heavy gates are skipped under
 * `CEZ_DRY_RUN=1` so a mock cockpit run finishes after the probes pass.
 */

export type StackId = 'laravel' | 'python' | 'go' | 'frontend' | 'docs' | 'devops';

export interface StackTemplate {
  id: StackId;
  /** Catalog / workflow name — also the skill name. */
  name: `stack-${StackId}`;
  description: string;
  /** Binaries that must be on PATH before any gate runs. */
  tools: readonly string[];
  /** Shell after the tool probes (skipped when CEZ_DRY_RUN=1). */
  gates: string;
}

const NEED_FN = `need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing tool: $1 — install it to run the $STACK stack template." >&2; exit 127; }; }`;

export const STACK_TEMPLATES: readonly StackTemplate[] = [
  {
    id: 'laravel',
    name: 'stack-laravel',
    description: 'Laravel/PHP feature work with Pint, PHPStan and Pest/PHPUnit gates.',
    tools: ['php', 'composer'],
    gates: [
      'if [ -x ./vendor/bin/pint ]; then ./vendor/bin/pint --test; else echo "vendor/bin/pint not found — run composer install"; exit 1; fi',
      'if [ -x ./vendor/bin/phpstan ]; then ./vendor/bin/phpstan analyse --memory-limit=1G; else echo "vendor/bin/phpstan not found — run composer install"; exit 1; fi',
      'if [ -x ./vendor/bin/pest ]; then ./vendor/bin/pest; elif [ -x ./vendor/bin/phpunit ]; then ./vendor/bin/phpunit; else echo "Neither pest nor phpunit in vendor/bin — run composer install"; exit 1; fi',
    ].join(' && '),
  },
  {
    id: 'python',
    name: 'stack-python',
    description: 'Python feature work with Ruff and pytest gates.',
    tools: ['python3'],
    gates: [
      'need ruff',
      'need pytest',
      'ruff check .',
      'pytest',
    ].join(' && '),
  },
  {
    id: 'go',
    name: 'stack-go',
    description: 'Go feature work with gofmt, go vet and go test gates.',
    tools: ['go'],
    gates: [
      'test -z "$(gofmt -l .)" || { echo "gofmt reported unformatted files"; gofmt -l .; exit 1; }',
      'go vet ./...',
      'go test ./...',
    ].join(' && '),
  },
  {
    id: 'frontend',
    name: 'stack-frontend',
    description: 'Frontend (JS/TS) feature work with lint, typecheck and unit-test gates.',
    tools: ['node', 'npm'],
    gates: [
      'npm run lint --if-present',
      'npm run typecheck --if-present',
      'npm test --if-present',
    ].join(' && '),
  },
  {
    id: 'docs',
    name: 'stack-docs',
    description: 'Documentation and Markdown changes with a lightweight repo sanity check.',
    tools: ['git'],
    gates: 'git rev-parse --is-inside-work-tree >/dev/null',
  },
  {
    id: 'devops',
    name: 'stack-devops',
    description: 'DevOps/Docker/CI changes with compose validation when Docker is available.',
    tools: ['docker'],
    gates: [
      'if [ -f docker-compose.yml ] || [ -f compose.yml ] || [ -f compose.yaml ]; then docker compose config >/dev/null; else echo "No compose file — skipping compose config"; fi',
    ].join(' && '),
  },
];

/** Shell that fails fast with a clear Missing tool line (exit 127). */
export function stackVerifyCommand(stack: StackTemplate): string {
  const probes = stack.tools.map((tool) => `need ${shellQuote(tool)}`).join('; ');
  return [
    `STACK=${shellQuote(stack.id)}`,
    NEED_FN,
    probes,
    // Mock path: agents are mocked under CEZ_DRY_RUN; skip heavy gates once tools are present.
    `if [ "\${CEZ_DRY_RUN:-}" = "1" ]; then echo "CEZ_DRY_RUN=1: ${stack.id} tool probes passed; skipping stack gates."; exit 0; fi`,
    stack.gates,
  ].join('\n');
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function stackWorkflow(stack: StackTemplate): WorkflowDef {
  const implement: WorkflowStepDef = {
    id: 'implement',
    name: 'Implement',
    skill: stack.name,
    prompt: '{{task}}',
  };
  const verify: WorkflowStepDef = {
    id: 'verify',
    name: 'Verify',
    command: stackVerifyCommand(stack),
    // Exit 1 = gate failed (retry agent). Exit 127 = missing tool — fail the run immediately.
    onFail: { retry: 'implement', max: 2, retryOn: [1] },
  };
  return {
    name: stack.name,
    description: stack.description,
    source: 'built-in',
    steps: [implement, verify],
  };
}

export const STACK_WORKFLOWS: readonly WorkflowDef[] = STACK_TEMPLATES.map(stackWorkflow);

export const STACK_WORKFLOW_NAMES: readonly string[] = STACK_TEMPLATES.map((s) => s.name);
