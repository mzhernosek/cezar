---
name: stack-laravel
description: Laravel/PHP feature work — conventions, Pint/PHPStan/Pest gates, and a clear Definition of Done. Use when the task targets a Laravel or PHP codebase.
---

# Laravel stack

Implement `{{task}}` in a Laravel/PHP project. Prefer existing app patterns over inventing new layers.

## Boundaries

- Stay inside the modules and routes the task names. Do not refactor unrelated packages.
- Prefer Form Requests, Policies, Jobs and existing service classes over one-off controllers.
- Migrations must be reversible when the project already uses that style.
- Never commit `.env`, credentials, or generated secrets.

## Quality gates (run by the `stack-laravel` workflow)

1. `./vendor/bin/pint --test`
2. `./vendor/bin/phpstan analyse`
3. `./vendor/bin/pest` or `./vendor/bin/phpunit`

If a binary is missing, stop and say which tool to install — do not invent a substitute gate.

## Definition of Done

- Acceptance criteria in the task are met or explicitly marked blocked with a reason.
- New behavior has a Pest/PHPUnit test when the project already tests that layer.
- Pint and PHPStan are clean for the files you touched.
- No secrets or environment-specific paths landed in the diff.
