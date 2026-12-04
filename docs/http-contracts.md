# HTTP contracts

Membership operations use their declared REST aliases. The gateway rejects
automatic action-name mappings for `tenants.*`, `tenantUsers.*`, and `users.*`
before authentication. Broker calls remain available. Database-generated REST
metadata alone is insufficient to identify a membership HTTP contract.

Other existing REST action-name mappings are retained: fishing web clients use
`GET /objects/search`. Actions without REST metadata remain unavailable through
automatic mapping. The main route therefore keeps `mappingPolicy: 'all'` with
the targeted membership check in `onBeforeCall`; switching every service to
`restrict` would require a wider caller migration. The auth route retains its
four-action whitelist and explicit login, eVartai and refresh aliases.

`PATCH /tenants/:id` uses `tenants.updateDetails`, which accepts only the ID and
company/contact fields (`name`, `email`, `phone`, `code`). The auth-group binding
is supplied by server provisioning. Generic tenant create/update and
find-or-create actions retain broker visibility without HTTP publication.
User invitation already forwards only declared contact fields and obtains its
identity from auth; that behavior is retained.

Unexpected server failures keep their HTTP error status and expose a generic
message without database details. Client validation and authorization errors
keep their existing structured response.

## Caller inventory

Paths below omit the gateway/proxy prefix. This is a source review of the
listed revisions, not a browser or environment verification. No source caller
was found for membership action-name fallback URLs in these repositories.
Existing declared aliases, including database-generated `/all` and `/count`
aliases, remain available with their existing scopes and role checks.

| Source | Revision | Relevant calls retained |
| --- | --- | --- |
| `biip-uetk-web`, `src/api.ts` (public and signed-in UI) | `ea75614ce0aef4cc2b24a8a25902e06849f72a20` | Auth login/eVartai/refresh, `/users/me`, `/users/logout`, `/users`, `/users/:id`, `/tenants/:id`, `/search`, requests/forms CRUD and histories, uploads |
| `biip-admin-web`, `src/modules/uetk/api.ts` | `73cc2381768bb7207963ce4361c0055d735641f7` | Tenants/users CRUD, `/tenants/:id/users[/:userId]`, requests/forms CRUD and histories, request PDF, uploads/download |
| `biip-maps-web`, `src/utils/requests/search.ts` | `9af0b855017eaee32c9220e826de59a352512cfd` | Public `/objects`, including `searchFields[]=cadastral_id` and geometry population |
| `biip-zuvinimas-web`, `src/utils/api.ts` | `ed71a70a0d7079ef4a83011e19bae0939305f20a` | Public `/objects/search` |
| `biip-zvejyba-web`, `src/utils/api.ts` | `ee78c8040deee99be4a2ca3eb87143ad22609ba3` | Public `/objects/search` |
| `biip-zuvinimas-api`, `services/locations.service.ts`, `services/mandatoryLocations.service.ts` | `d9541c3d7ac15107c25e9d2d4d15171071c488fe` | `/objects` with category and cadastral-ID queries, `/search` |
| `biip-zvejyba-api`, `services/location.service.ts` | `7050bda5193b58603fbbfd626cbb90684f6ec28f` | `/objects` with cadastral-ID equality or `$in`, and a field projection |

Additional source searches found no UETK membership HTTP calls in
`biip-gyvunai-api` (`21b17b1828bd97b37dbdb27081a223f0dca6080b`),
`biip-hidro-api` (`be3cb041a4f2df985afa4da5072b2bdcd552aa61`),
`biip-hidro-web` (`e0bd9603e819f741dbe64abcc44248058ededbbe`),
`biip-rusys-api` (`56ba6a3bda0d23f135c2eb57c1e351f3cc86f3b4`), or
`risr-web` (`1eb89456de99e2b7c0e10f7a0897b0284e4db72f`). UETK references
in these sources also describe GIS layers or their own domain endpoints.

The fallback URLs removed from the previous REST-bearing action set are
`users/{find,count,list,get,invite,removeUser,updateUser}` and
`tenants/{find,count,list,get,update,invite,removeTenant}`. Their declared REST
paths remain; tenant PATCH delegates to the new checked wrapper. `tenantUsers`
had no REST-bearing fallback actions; its explicitly configured profile and
tenant membership aliases remain. Other internal action-name paths were
already rejected and stay rejected.

Within this API, auth provisioning, population handlers and tenant/user
operations call these actions through `ctx.call`, `broker.call`, or service
methods; the HTTP-only check does not alter those callers.

`membership-http.spec.ts` uses real generated action metadata, the real gateway,
and the real role validator with synthetic identity providers and action
handlers. It checks anonymous, user, tenant-user, tenant-admin and admin access,
preserved tenant/profile/user aliases and tenant update field forwarding.
It does not exercise external auth or persisted membership scopes.

## Local database verification

The optional integration script uses Node 18, the real gateway and database
services, repository migrations, and a synthetic PostGIS schema. Auth identity
providers and generation queues are local stand-ins. It also checks persisted
request visibility and tenant update field forwarding, the default public
listing, both object-search paths, map geometry population, and generic HTTP
responses for a missing database relation.

From the repository root, choose a unique Compose project name:

```sh
docker compose -p uetk-http-local -f test/integration/compose.yml up -d --wait
docker compose -p uetk-http-local -f test/integration/compose.yml port postgres 5432
node test/integration/http-contracts.cjs <reported-port>
docker compose -p uetk-http-local -f test/integration/compose.yml down
```

The script constructs its own localhost connections and synthetic credentials;
it does not load application environment files or call external providers.
