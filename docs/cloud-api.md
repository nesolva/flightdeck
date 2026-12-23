# The accounts server

What Flightdeck asks the server of the [accounts](account.md), and what it has to answer. The server is not in this
repository. `src/account/client.mjs` is the only thing that calls it, and `test/ui/cloud.mjs` is a stand-in that follows this
page.

To work with one, give its address to the daemon and to the commands:

```sh
node test/ui/cloud.mjs                        # prints its address
FLIGHTDECK_CLOUD_URL=http://127.0.0.1:PORT fdeck app
```

The address is an origin alone: `https`, or `http` on `127.0.0.1` or `localhost`. The service made by `fdeck daemon install` does
not get the variable.

## Rules

- Requests have a time limit of 15 seconds. A redirect is an error. An answer is a JSON object of at most 256 KB.
- `POST` bodies are forms (`application/x-www-form-urlencoded`), as OAuth has them.
- `401` on a `/v1/` route means that the session ended, and Flightdeck forgets it. Any other failure (`403`, `429`, `5xx`)
  leaves the user signed in with what was known: never answer `401` for a fault of the server.
- Fields that are not here are ignored. Texts are cut at 200 characters.
- The client is `flightdeck`. It is public: it has no secret.

## Signing in, with a browser

`GET /oauth/authorize`, opened in the user's browser:

| Field | Value |
|---|---|
| `response_type`, `client_id` | `code`, `flightdeck` |
| `redirect_uri` | `http://127.0.0.1:<port>/callback`. The port changes each time: accept any, and nothing but this host and path |
| `code_challenge`, `code_challenge_method` | PKCE, always `S256` |
| `state` | to give back as it came |
| `screen_hint` | `login` or `signup`. Who has an account and comes to sign up is signed in, and the other way round |
| `provider` | `google`, `github` or `email`, when the user chose one |
| `ui_locales` | `es` or `en` |

It ends by going to `redirect_uri` with `code` and `state`, or `error` (`access_denied` when the user cancels) and `state`. It
should add `iss`, its own origin: another value is refused.

`POST /oauth/token` with `grant_type=authorization_code`, `client_id`, `code`, `code_verifier`, `redirect_uri`, `device_name` and
`device_platform`. The code works once, for a minute or so:

```json
{ "access_token": "…", "token_type": "Bearer", "device_id": "device_1" }
```

The session is an opaque text of 16 to 4096 visible characters. It is one for each computer, does not expire by itself while
it is used, and can be ended. There is no refresh token.

## Signing in, with a code

`POST /oauth/device` with `client_id`, `screen_hint` and `ui_locales`:

```json
{ "device_code": "…", "user_code": "WXYZ-2345", "verification_uri": "https://…/device",
  "verification_uri_complete": "https://…/device?code=WXYZ-2345", "expires_in": 600, "interval": 5 }
```

Both addresses are of the server's own origin. The page says which computer asks, and has the user confirm.

`POST /oauth/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code`, `client_id`, `device_code`, `device_name` and
`device_platform`, every `interval` seconds. Until it is approved, `400` with `error`: `authorization_pending`, `slow_down` (5
seconds more from then on), `access_denied` or `expired_token`. Approved, the same answer as with a browser.

## Ending a session

`POST /oauth/revoke` with `client_id` and `token`. `200`, also when there is no such session.

## The account

With `Authorization: Bearer <session>`.

`GET /v1/account`:

```json
{
  "user": { "id": "user_1", "name": "Alex Acme", "email": "alex@acme.example" },
  "plan": { "id": "pro", "name": "Pro", "status": "active", "renewsAt": "2027-01-15T00:00:00Z", "commercial": true },
  "organizations": [{ "id": "org_1", "name": "Acme", "role": "owner" }]
}
```

| Field | Value |
|---|---|
| `user.id`, `user.email` | required. `name` may be null |
| `plan.id` | `personal`, `pro`, `team` or `enterprise`. For another one, `name` is shown |
| `plan.status` | `active`, `trialing`, `past_due`, `canceled`. The app warns of the last three |
| `plan.renewsAt` | a date, or null |
| `plan.commercial` | whether the plan has the [commercial licence](license.md) |
| `organizations[].role` | `owner`, `admin`, `member` or `billing` |

`GET /v1/devices`: `{ "devices": [{ "id", "name", "platform", "lastSeen" }] }`, with the one that asks.

`DELETE /v1/devices/<id>`: ends that computer's session. Any 2xx.

## Pages for people

Flightdeck links to these, in the user's browser: `/account` (details, billing, closing the account), `/plans`, `/terms` and
`/privacy`.
