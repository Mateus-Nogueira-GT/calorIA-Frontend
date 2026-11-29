# Contrato do push de reengajamento (congelado)

Spec: `../../2026-11-29-push-reengajamento.md` §7. O backend (frente A) e o app (frente B) usam estes
mesmos arquivos nos testes de contrato. Mudança aqui só com mudança na spec e aviso à outra frente.

| Arquivo | Uso |
|---|---|
| `device-register.request.json` | `POST /push/devices` válido → `204` |
| `device-register.invalid-token.json` | `POST /push/devices` com token malformado → `422 INVALID_PUSH_TOKEN` (`response`) |
| `device-seen.request.json` | `POST /push/devices/seen` → `204` |
| `device-delete.json` | `DELETE /push/devices/:token` → `204` (idempotente) |
| `opened.request.json` | `POST /push/opened` → `204` |
| `profile.patch.json` | campos novos aceitos em `PATCH /users/me` (+ exemplos inválidos → `400`) |
| `profile.response.json` | `GET /users/me` com os campos novos |
| `notification-payloads.json` | `data` da notificação por passo + casos que o app ignora; `route` é o destino no app |
