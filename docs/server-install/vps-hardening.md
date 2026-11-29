# VPS hardening, backup, upgrade, and vulnerability response

Operational companion to the [Ubuntu / Debian VPS](./ubuntu-vps.md) installer
(OPS-804). Cezar stays loopback-bound; nginx (or your proxy) is the only public
surface. This guide is the checklist operators run after install, when moving
hosts, when rolling a new version, and when a CVE lands.

Supported clean-test targets: **Ubuntu 22.04 (jammy)** and **Ubuntu 24.04
(noble)**. The same recipes are exercised offline in
`packages/cezar/src/ops/vps-lifecycle.test.ts` (install fixture → backup →
wipe → restore → upgrade checklist for each LTS).

---

## Hardening checklist

Run after `node packages/cezar/dist/index.js server-install --platform ubuntu-vps` (or
`--external-proxy`) completes.

| Id | Check | How to verify |
|----|-------|---------------|
| `loopback_bind` | Cezar listens on loopback only | `ss -ltnp` shows `127.0.0.1:<port>` (or the deliberate `--bind-host`) |
| `reverse_proxy_tls` | Public surface terminates TLS | `curl -I https://<domain>`; `sudo certbot renew --dry-run` when using Let's Encrypt |
| `http_basic_auth` | Anonymous requests are challenged | bare `curl` → `401`; with htpasswd credentials → `2xx`/`3xx` |
| `firewall_80_443` | Host / cloud firewall admits only SSH + proxy ports | `ufw status` / security group: `22`, `80`, `443` — never the cockpit port |
| `ssh_key_only` | SSH rejects passwords | `PasswordAuthentication no`; prefer no root password login |
| `unattended_security_updates` | Distro security updates apply | `unattended-upgrades` installed; auto-upgrades enabled |
| `cez_home_modes` | Home and secrets stay owner-only | `~/.cezar` `0700`; `secrets/.key` and tracker files `0600` |
| `no_agent_production_creds` | Agents never see deploy credentials | SEC-701 strips `CEZ_DEPLOY_*` / `PRODUCTION_DEPLOY_*` from agent env |
| `deny_by_default_cors` | Origin guard stays closed | Cross-origin mutating `/api` → `403` |

> The default install already covers loopback bind, nginx TLS + htpasswd, and
> ufw `Nginx Full` when ufw is active. The SSH / unattended-upgrades / mode
> rows are host policy — keep them with the rest of the box.

---

## Backup

There is no separate `cezar backup` CLI. Snapshot the layout the process already
uses (same inventory as `createVpsBackup` in `packages/cezar/src/ops/vps-lifecycle.ts`):

1. Pause unattended work (automations / managers) so the tree is quiet.
2. Copy allowlisted entries from `CEZ_HOME` (default `~/.cezar`):
   `config.json`, `config.json.bak`, `agent-accounts.json`, `server.json`,
   `server-instances/`, `secrets/`, `tracker-connections/`, `releases/`.
3. For every project the cockpit serves, copy `<repo>/.ai/cezar/` (runs index,
   NDJSON, attachments, workflows state).
4. Confirm you can recover the Secrets data key (OS keychain **or**
   `~/.cezar/secrets/.key`). Ciphertext alone is not enough on a new host.
5. Store the archive off-box with modes that keep it owner-only.

```bash
# Example — adjust CEZ_HOME / project paths; keep the archive private.
CEZ_HOME="${CEZ_HOME:-$HOME/.cezar}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
DEST="/var/backups/cezar/$STAMP"
mkdir -p "$DEST/cez-home" "$DEST/projects"
for name in config.json config.json.bak agent-accounts.json server.json \
  server-instances secrets tracker-connections releases; do
  [ -e "$CEZ_HOME/$name" ] && cp -a "$CEZ_HOME/$name" "$DEST/cez-home/"
done
# repeat per project root:
#   cp -a /srv/my-repo/.ai/cezar "$DEST/projects/my-repo/.ai/"
```

`config.json.bak` alone restores a damaged registry — it is **not** a full
backup of tasks, credentials, or repos.

---

## Restore

1. Install Ubuntu 22.04 or 24.04, create the service user, restore `CEZ_HOME`
   and each project checkout (including `.git` if you need history).
2. Put the Secrets key back before starting the service.
3. Re-run or resume `server-install` only if nginx / systemd units are missing;
   an intact `server.json` plus `server-deploy` is enough when units remain.
4. `curl --fail-with-body -sS http://127.0.0.1:4321/api/v1/health`
5. Sign in through the proxy; confirm projects and a recent run still load.
6. Re-enable automations only after paths and agent CLIs are verified.

Clean-env proof (no VPS required):

```bash
npm test -- packages/cezar/src/ops/vps-lifecycle.test.ts
```

That suite builds a fresh sandbox for **22.04 and 24.04**, writes an install
fixture, backs it up, deletes the live tree, restores into a new tree, and
checks the upgrade / hardening / vulnerability checklists.

---

## Upgrade

Reuse the upstream redeploy path — do not hand-edit unit files for a routine
version bump.

```bash
# From a checkout on the box:
git pull && npm ci && npm run build
node packages/cezar/dist/index.js server-deploy --platform ubuntu-vps

# For a particular revision, check it out before building and redeploying.
```

`server-deploy` restarts the systemd unit, waits for loopback health, and
re-runs the authenticated end-to-end check. A non-zero exit means the old
process may still be serving — see the [ubuntu-vps troubleshooting](./ubuntu-vps.md#troubleshooting)
table. Take a backup first when the host holds irreplaceable run history.

If the **unit file** itself changed (installer upgrade), use
`server-install --reconfigure autostart` instead of deploy alone.

---

## Vulnerability response

1. **Triage** — read the advisory; decide whether the cockpit API, agent env, or
   only a transitive tool is affected.
2. **Contain** — if the public front is implicated, close `80`/`443` (ufw /
   cloud SG) or rotate htpasswd; set `CEZ_AUTOMATIONS=0` while investigating.
3. **Patch dependencies** — on a checkout run `npm audit --audit-level=high`
   (same gate as fork CI / FORK-005); apply compatible lockfile updates.
4. **Upgrade the host** — `server-deploy` (or `node packages/cezar/dist/index.js server-deploy …`) so
   the running unit picks up the fix.
5. **Verify** — loopback `/api/v1/health`, anonymous HTTPS → `401`,
   authenticated session works; optional `CEZ_DRY_RUN=1` task.
6. **Disclose** — novel product issues go to
   [SECURITY.md](../../SECURITY.md) (private GitHub advisory on this fork, or
   upstream `security@openmercato.com` when the finding is shared). Do not file a
   public issue with a working exploit.

Dependency findings that stay below `--audit-level=high` follow the same
triage notes as [FORK-008](../../tasks/FORK-008.md).

---

## Related

- [Ubuntu / Debian VPS install](./ubuntu-vps.md)
- [Remote access overview](./README.md)
- [Architecture: operations](../site/content/docs/04-architecture/07-operations.mdx)
- [SECURITY.md](../../SECURITY.md)
