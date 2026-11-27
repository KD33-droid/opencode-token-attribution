# GitHub push 403 — authentication diagnosis

**Status:** diagnosis only. No credentials inspected or changed, no re-authentication, no remote/config change, no push, no new commit, no repository file modification other than this report.

## Verified local state

- Repository: `/home/kd/projects/opencode-token-attribution`
- Branch: `master`
- Commit ready to push: `c3d4eec0afbdb901e64a806ae352a332de27da53`
- Working tree: clean
- Remote: `origin` → `https://github.com/KD33-droid/opencode-token-attribution` (no credentials in URL)

## GitHub CLI account

- Authenticated account: `KD33-droid`
- Authentication source: system keyring
- Active account: yes
- Git operations protocol: HTTPS
- Token value: intentionally not inspected, extracted or reproduced.
- Authenticated login confirmed via a read-only GitHub CLI API call.

## Git push authentication identity

- GitHub credential helper configuration delegates `https://github.com` to `gh auth git-credential`.
- Therefore Git uses the same GitHub CLI credential as `gh`.
- The earlier push error identified the authenticated identity as `KD33-droid`, matching the GitHub CLI account.

## Repository permission observed through GitHub CLI

- Repository: `KD33-droid/opencode-token-attribution`
- Viewer permission for the authenticated GitHub CLI account: `ADMIN`

## Likely cause of the 403

The 403 is **not** explained by a wrong account or by lack of repository permission: the GitHub CLI account and the Git push identity are both `KD33-droid`, and that account has `ADMIN` permission on the target repository.

The most likely cause is **insufficient token scope for Git writes**:

- The token used by `gh`/Git can authenticate and read repository metadata.
- A repository-content write was denied during `git push`.
- `gh auth status` did not report classic-token scopes, which is consistent with a fine-grained personal access token whose repository `Contents` permission is read-only or otherwise lacks write access.

Less likely but not fully distinguishable without inspecting token metadata: an expired/stale cached credential that still authenticates for reads but not writes. No credential value was inspected, so this cannot be confirmed.

## Minimum corrective action to perform manually

1. In GitHub account settings, update the token used by `gh auth login` (or create a new fine-grained token) with **Contents: write** permission for `KD33-droid/opencode-token-attribution`.
2. Refresh the local GitHub CLI credential via your normal authenticated login flow.
3. Retry:

   ```sh
   git push origin master
   ```

Do not add a token to the remote URL and do not store credentials in the repository.

## Note on the GitHub MCP server request

The supplied URL points to the official GitHub MCP server. Adding that server would require configuration changes and a credential source, and is outside this diagnosis-only task. It was not added. Provide explicit authorization and an approved credential-handling path if that integration is desired.
