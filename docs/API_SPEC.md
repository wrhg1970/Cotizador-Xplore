# API REST — especificación inicial

Base path: `/api/v1`. JSON UTF-8. OpenAPI debe ser fuente verificable de contratos. Todos los endpoints autenticados salvo callbacks/webhooks específicamente documentados.

## Convenciones
- IDs UUID; dinero como strings decimales en JSON.
- Paginación cursor o `page/limit` con límites.
- Errores: `{ "code": "VALIDATION_ERROR", "message": "...", "correlationId": "...", "details": [] }`; no filtrar stack traces.
- `Idempotency-Key` para operaciones repetibles que creen envíos/syncs.
- `If-Match` o `version` para evitar sobrescrituras.
- Filtrado por oficina aplicado en servidor.

## Endpoints propuestos
### Identidad / catálogos
- `GET /health` (vivo) y `GET /health/ready` (vivo y con base de datos; 503 si no responde), públicos, cuerpo `{ "status": "ok" }`.
- `GET /me` — mientras un administrador del sistema «ve como» otra persona trae `simulatedBy` (el administrador real)
- `GET /simulation/users`, `POST /simulation {userId}`, `DELETE /simulation` — «Ver como» (solo `SYSTEM_ADMIN`, usuarios activos de su agencia). Mientras dura, la sesión usa los roles y oficinas de esa persona y toda escritura responde 403 `SIMULATION_READ_ONLY` (salvo salir y cerrar sesión). Auditado como `auth.simulation_started` / `auth.simulation_ended` con el administrador real como actor
- `GET /offices`
- `GET /catalogs/countries`
- `GET /catalogs/currencies`
- `GET /concept-templates` — catálogo de rubros de la hoja EE (activos; el administrador del sistema ve también los inactivos)
- `GET /offices/{officeId}/quote-templates` — plantillas de la oficina (lado cotizador)
- `POST /quotes/{quoteVersionId}/template` — guarda la versión como plantilla (cotizador o coordinador)
- `GET /quote-templates/{id}` — conceptos y % de una plantilla para cargarlos en un borrador abierto
- `DELETE /quote-templates/{id}` — retira la plantilla (quien la creó o el coordinador)
- `POST /concept-templates`, `PATCH /concept-templates/{id}` — solo administrador del sistema, con auditoría
- `GET /users?officeId=...` (solo administradores autorizados)
- `GET /dashboard` — «Mi trabajo»: pendientes del usuario (`SUBMIT_REQUEST`, `ASSIGN`, `QUOTE`, `FIX_QUOTE`, `APPROVE`, `SEND`, `RECORD_OUTCOME`), conteo de solicitudes por oficina y estado, y `requests`: hasta 100 solicitudes abiertas de su alcance (más las ganadas que aún no salen) con etapa 1–4 (Solicitada, Cotizada, Aprobada, Enviada), rol del usuario (`REQUESTER`, `ASSIGNEE`, `SUPPORT`), número de escenarios, precio por alumno de la versión más avanzada (nunca costos) y `proposalQuoteId` (versión aprobada, enviada o ganadora cuya propuesta al cliente se abre con «Ver propuesta ↗» desde Inicio; null si no hay). Sin borradores ajenos
- `GET /dashboard/executive?officeId&from&to` — Dashboard ejecutivo: solicitudes creadas en el periodo (por defecto, del 1 de enero a hoy; sin borradores) con totales, abiertas por etapa, conversión (ganadas ÷ ganadas + perdidas), monto ganado por moneda (precio al cliente, sin convertir tipos de cambio ni mostrar costos/margen), desglose por oficina y por mes, y salidas ganadas de los próximos 60 días. Incluye `requests`: una fila por solicitud del periodo (folio, grupo, colegio, programa, oficina, destino, alumnos, chaperones, staff, escenarios, fechas de creación, entrega y primer envío, `stage` de Mi trabajo y `reached` 1-5 del embudo Nueva → En cotización → Aprobada → Enviada → Aceptada, `budgetMxn` solo si el colegio dio presupuesto en MXN, `volumeMxn` = precio de grupo de la versión ganadora o más avanzada en MXN, null si no tiene tipo de cambio a MXN). `commissionMxn` (comisión del grupo en MXN) solo aparece en solicitudes de oficinas donde el usuario puede ver costos internos. Solo coordinadores, auditores y administradores, dentro de sus oficinas (403 fuera de ellas; 400 si el rango es inválido).
- `GET /official-rates` — tipos de cambio oficiales vigentes (el más reciente por par), para cualquier usuario con sesión. `POST /official-rates` `{fromCurrency, toCurrency, rate, rateDate, source}` publica uno nuevo; solo administrador del sistema, auditado como `official_rate.published`. No se editan ni borran.
- `GET /official-rates/history` — todos los tipos guardados de la agencia (hasta 1,000, del más reciente al más antiguo): `{fromCurrency, toCurrency, rate, rateDate, source}`. Cualquier usuario con sesión.
- `GET /role-policies`, `PUT /role-policies/{role}` — permisos por rol (`canView`, `canCreate`, `canEdit`, `canDelete`, `allOffices`, `viewInternalCosts`, `exportInternalXlsx`, `approvalLimitMxn`); solo administrador del sistema, con auditoría. `SYSTEM_ADMIN` no es editable. `GET /me` incluye `policies`
- `POST /offices` — alta de oficina (administrador del sistema)
- `GET /offices/all` — todas las oficinas, activas o no, con cuántas solicitudes, privilegios y plantillas tienen (administrador del sistema). `GET /offices` sigue devolviendo solo las activas
- `PATCH /offices/{id}` — `{code?, name?, active?}`: renombrar, cambiar código o desactivar/activar; 409 si el código ya existe. Auditado como `office.updated` con antes y después
- `DELETE /offices/{id}` — borra solo una oficina vacía (sin solicitudes, privilegios ni plantillas); si tiene historial responde 409 y hay que desactivarla. Auditado como `office.deleted`
- `PUT /users/{id}/offices` — `{officeIds}`: oficinas donde aplican los privilegios del usuario (todos salvo administrador del sistema); solo administrador del sistema, auditado como `user.offices_updated`. `GET /users` incluye `officeIds` solo para el administrador del sistema
- `GET /audit-logs?officeId&action&actorEmail&entityId&from&to&page&limit` — bitácora de solo lectura; coordinador de oficina y auditor ven sus oficinas, administrador del sistema todo (incluye inicios de sesión y cambios globales). `action` filtra por prefijo (`quote.`), fechas `YYYY-MM-DD` inclusivas, `limit` ≤ 100
- `GET /audit-logs/export.csv` — mismos filtros y alcance que la lista, sin paginar (máximo 10 000 filas), CSV UTF-8 con celdas tipo fórmula neutralizadas; la descarga queda auditada como `audit_log.exported`.

### Solicitudes
- `POST /requests`
- `GET /requests` — filtros `officeId`, `status`, `assignedToMe`, `stage` (`QUOTING` incluye por asignar, `APPROVAL` = por aprobar, `APPROVED` = un escenario aprobado sin enviar, `SENT`, `WON`) y `q` (folio exacto, o grupo, colegio o ciudad); cada fila trae `scenarios` (número) y `stage` (1-4 de «Mi trabajo»); la respuesta trae `stageCounts` (solicitudes por pestaña con los mismos filtros). `GET /requests/{id}` también trae `stage`. «Por aprobar» y «Aprobada» no son estados guardados: salen de los escenarios de una solicitud «En cotización»
- `GET /requests/{requestId}`
- `PATCH /requests/{requestId}` — incluye `specifications` (objeto `TripSpecs` con 7 bloques de texto opcionales, o `null` para borrarlas), igual que `POST /requests`
- `GET|POST /requests/{requestId}/attachments`, `GET|DELETE /requests/{requestId}/attachments/{attachmentId}` — archivos de la solicitud. Subir: `{fileName, fileBase64}` (3 MB, máximo 20 por solicitud), quien vea la solicitud y tenga «Editar» en su oficina; el tipo se detecta por los bytes contra una lista permitida (PDF, PNG, JPG, XLSX, DOCX, PPTX, CSV, TXT) y se descarga siempre como adjunto con `nosniff`. Borrar: quien lo subió o un rol con «Borrar». Auditoría `request.attachment_added|removed` con nombre y tamaño, nunca el contenido.
- `GET|PUT /requests/{requestId}/team`, `GET /requests/{requestId}/team/candidates` — ejecutivo comercial (uno) y personas de apoyo (hasta 20), solo de la oficina de la solicitud. Lo arma el solicitante o el coordinador mientras la solicitud esté abierta; auditado como `request.team_updated`. El ejecutivo comercial cuenta como titular en «Mi trabajo».
- `POST /requests/{requestId}/submit`
- `POST /requests/{requestId}/assign`
- `POST /requests/{requestId}/outcome` — respuesta del cliente a una solicitud enviada (`SENT`): `{outcome:"WON", versionId, version}` (la versión debe estar enviada y ser de esa solicitud) o `{outcome:"LOST", reason, version}`. Solo el cotizador asignado o el coordinador; la solicitud queda cerrada y se audita (`request.won` / `request.lost`). `GET /requests/{id}/proposals` incluye `sent`
- `POST /requests/{requestId}/archive` y `/unarchive` — `{version}`. Rol con «Borrar» de la oficina, en cualquier estado. Archivada: fuera de listas, tableros, alertas, reportes y recordatorios; solo lectura; su liga pública da 404. `GET /requests?archived=true` lista solo archivadas (por defecto se ocultan). Auditoría `request.archived|unarchived`.
- `DELETE /requests/{requestId}` — `{folio}` (se reescribe para confirmar). Solo archivadas y rol con «Borrar». Borra de verdad solicitud, escenarios, versiones, líneas, TC, revisiones, envíos, ligas, aceptación, archivos, comentarios y equipo. Antes escribe `request.purged` (folio, grupo, estado, número de versiones y archivos) en la bitácora general, que sobrevive.
- `POST /requests/{requestId}/comments`
- `GET /requests/{requestId}/timeline` — eventos de la solicitud (con id) y, para quien ve costos, también los de sus versiones de cotización; cada evento trae `entityId` (la versión, o la solicitud) para filtrar por escenario
- `POST /requests/{requestId}/attachments`

### Escenarios/versiones
- `POST /requests/{requestId}/scenarios`
- `POST /scenarios/{scenarioId}/duplicate`
- `PATCH /scenarios/{scenarioId}` `{ name }`: renombra el escenario (quien trabaja la cotización, solicitud en cotización); 409 `SCENARIO_SENT` si alguna versión ya se envió; auditoría `quote.scenario.renamed`.
- `GET /requests/{requestId}/scenarios` — cada escenario con su última versión, quién la preparó (`preparedBy`) y el estado de firmas (`policy`, p. ej. «Firmas 1/2: Ana (la preparó). Falta la firma de otro autorizador»)
- `POST /scenarios/{scenarioId}/versions`
- `GET /quotes/{quoteVersionId}`
- `PATCH /quotes/{quoteVersionId}` (solo borrador). Acepta `targetMarginRate` (% de comisión sobre el precio final) o `targetPricePerParticipant` (precio final entero; el servidor deriva el %), nunca ambos. Errores: `PRICE_BELOW_COST`, `PRICE_UNREACHABLE`, `FX_REQUIRED`. También acepta `paymentPlan` (inscripción en % o monto + 1 a 15 parcialidades mensuales/quincenales/semanales; `overrides` opcional con `{number, amount?, dueDate?}` por parcialidad editada a mano), `studentsPerFreePlace`/`freePlaceBenefit`, `itinerary`, `exclusions` y `showVolumePrices` (muestra al colegio la tabla de precio por tamaño de grupo, solo precios); la respuesta trae `paymentSchedule` y `freePlaces` calculados. `POST /requests/{id}/scenarios` acepta `templateId`. La respuesta incluye `sheet` con los subtotales de la hoja EE (fuera del hash de aprobación).
- `POST /quotes/{quoteVersionId}/import` — lee una hoja de costos con Gemini (Vertex AI) y devuelve conceptos propuestos, % de comisión, itinerario y «no incluye» validados con las mismas reglas que una edición; **no guarda nada**. Cuerpo: `{fileName, fileBase64}` (.xlsx/.csv, 3 MB) o `{sheetUrl}` (Google Sheets público). Solo el cotizador asignado o el coordinador, con versión en borrador o devuelta. Errores: `SHEET_IMPORT` (400), 502 si la IA falla, 503 si no está configurado. Límite: 10 por minuto
- `POST /quotes/{quoteVersionId}/read-link` — «✨ Leer liga» (2026-12-01): `{url}` (https). El servidor descarga la página (solo direcciones públicas: bloquea redes privadas, loopback, link-local/metadatos de Cloud Run y otros puertos; revisa cada redirección y la IP real de conexión; 2 MB y 10 s), le quita etiquetas y pide a Gemini `{title, includes, exclusions, paragraph, itinerary, warnings}`; además devuelve `images` (hasta 12 ligas https de fotos de la página: `og:image` e `<img>`, sin íconos, logos, SVG, GIF ni WebP), sacadas del HTML sin IA. **No guarda nada**: el editor muestra casillas y el usuario agrega lo marcado. Mismos permisos y límite que `/import`. Errores: `LINK_READ` (400), 502, 503. Audita `quote.link_read` solo con el host y conteos.
- `POST /requests/import` — lee una hoja (mismo cuerpo y límites que el anterior) y devuelve `{draft, warnings}`: los datos de la solicitud que encontró (grupo, cliente, programa, ciudad, país, fechas, participantes, chaperones, staff, requerimientos), cada uno validado con las mismas reglas que el formulario; lo inválido se descarta con aviso. **No guarda nada**: el formulario se llena y el usuario elige oficina y guarda. Requiere poder crear solicitudes en alguna oficina (403). Audita `request.import_previewed` solo con los nombres de campo, nunca los valores.
- `GET /quotes/{quoteVersionId}/export.xlsx` — Excel interno; exige el permiso `exportInternalXlsx` del rol. Pestañas: «Cotización» (formato de la hoja oficial EE: conceptos por estudiante, SubTotal 1 y 2, comisión y precio final a la izquierda; gastos de chaperones y fondo de emergencia a la derecha), «Conceptos» (detalle de cada línea), «Plan de pagos» (con gratuidades por ratio), «Itinerario» (con «No incluye»), «Tipos de cambio» y «Autorización y envío»
- `POST /quotes/{quoteVersionId}/calculate`
- `POST /quotes/{quoteVersionId}/submit-for-approval`
- `POST /quotes/{quoteVersionId}/approve` — una firma de quien tiene «Autorizar viaje». Basta una si quien firma no preparó ni corrigió la versión (creador, cotizador asignado, quien la corrigió o firmó al enviarla); si alguno de los firmantes la preparó o corrigió, hacen falta dos personas distintas. Firmar dos veces en la misma ronda: 403. Si quien la envía a autorizar (`submit`) tiene «Autorizar viaje», su envío queda como la firma «Firma de quien la preparó». Excepción: el súper admin (administrador del sistema de Estudiantes Embajadores) firma solo; su `submit` deja la versión APROBADA con la revisión «Firma del súper admin» y su `approve` siempre basta (aunque ya haya firmado).
- `PATCH /quotes/{quoteVersionId}` — además del cotizador asignado y el coordinador, la editan el «Ejecutivo comercial» y el «Apoyo» del equipo de la solicitud (solicitud en cotización, versión en borrador o devuelta, rol con «Editar» y «Ver costos»). Cada renglón de `lines` puede llevar el `id` que devolvió la API para seguir siendo el mismo renglón. Lo que cambia el equipo (o el autorizador que la corrige) queda en `teamEdits` (CHANGED con los valores anteriores, ADDED, REMOVED; quién y cuándo) hasta aceptarlo o aprobar la versión; `teamEdits` no entra en el hash que se firma. Auditoría `quote.version.updated` con `by: commercial-team`
- `POST /quotes/{quoteVersionId}/accept-team-edits` — «Aceptar cambios» del cotizador/coordinador: borra las marcas (`teamEdits`), conserva los valores y no cambia `rowVersion`. Auditoría `quote.team_edits.accepted`
- `POST /quotes/{quoteVersionId}/correct` — «Corregir» (solo «Autorizar viaje»): EN REVISIÓN vuelve a RETURNED con la revisión «En corrección por el autorizador[: comentario]» y ese autorizador puede editarla, firmarla y enviarla (`submit`) o devolverla al cotizador (`return`); APROBADA queda SUPERSEDED (congelada) y se responde una versión nueva en borrador, copiada, que ese autorizador edita. Auditoría `quote.correction_started`
- `POST /quotes/{quoteVersionId}/return` — «Devolver», comentario obligatorio; también la usa el autorizador que está corrigiendo para devolverla al cotizador. `reject: true` (ya sin botón en la web) = «Rechazar» (vuelve a cotización igual, el comentario queda como «Rechazada: …» y se audita como `quote.rejected`)
- `POST /quotes/{quoteVersionId}/correct` — «Corregir» (solo «Autorizar viaje»): EN REVISIÓN o APROBADA queda SUPERSEDED (congelada, solo lectura) y se responde una versión nueva copiada (n+1, RETURNED, mismo creador) con la revisión «En corrección por el autorizador[: comentario]»; ese autorizador la edita y la firma y envía (`submit`) o la devuelve al cotizador (`return`). Auditoría `quote.correction_started` sobre la versión congelada
- `POST /quotes/{quoteVersionId}/return` — «Devolver», comentario obligatorio. Una versión EN REVISIÓN queda SUPERSEDED (congelada, con el motivo en su historial) y se responde la versión nueva copiada (n+1, RETURNED, mismo creador, con el motivo) para el cotizador (Will, 2026-12-03). También la usa el autorizador que está corrigiendo para devolverla al cotizador. `reject: true` (ya sin botón en la web) = «Rechazar» (vuelve a cotización igual, el comentario queda como «Rechazada: …» y se audita como `quote.rejected`)
- `POST /quotes/{quoteVersionId}/revoke` — «Revocar aprobación»: quien puede autorizar devuelve una versión APROBADA y no enviada a RETURNED con motivo obligatorio («Aprobación revocada: …», auditada como `quote.approval_revoked`), para poder aprobar otro escenario
- `POST /quotes/{quoteVersionId}/withdraw` — «Retirar de autorización y editar»: el cotizador asignado o el coordinador regresa una versión EN REVISIÓN (aún sin aprobación final) a RETURNED para editarla; queda como revisión «Retirada de autorización para editar», se descarta una primera firma y se audita como `quote.approval_withdrawn`. Una versión aprobada o enviada no se retira
- `POST /quotes/{quoteVersionId}/accept` — «Aceptar» (Will, 2026-12-01): solo quien solicitó la cotización (`requesterId` de la solicitud), con la versión APROBADA y la solicitud en cotización. Marca `requesterAcceptedAt`/`requesterAcceptedById`, se audita como `quote.requester_accepted`. Responde solo `{ id, status, rowVersion, requesterAcceptedAt, requesterAcceptedById }` (el solicitante puede no ver costos). Si el solicitante firmó la aprobación, ya cuenta como aceptada
- `POST /quotes/{quoteVersionId}/request-review` — «Solicitar revisión»: mismo actor y estado; motivo obligatorio. La versión vuelve a EN REVISIÓN con la revisión «Revisión solicitada: …» (las firmas empiezan de nuevo), se borra la aceptación, se audita como `quote.requester_review_requested` y se avisa a los autorizadores. Al aprobarse otra vez hay que aceptarla de nuevo
- `POST /quotes/{id}/send` y `POST /quotes/{id}/shares` responden 409 `NOT_ACCEPTED` / 403 mientras una versión aprobada no esté aceptada por quien la solicitó. `GET /quotes/{id}/proposal` trae `requesterStep: { accepted, rowVersion }` solo para el solicitante; «Mi trabajo» le muestra la tarea `ACCEPT` («Por aceptar»)
- Un solo escenario aprobado por solicitud: `submit` y `approve` responden 409 `SCENARIO_ALREADY_APPROVED` si otro escenario de la misma solicitud tiene una versión aprobada o enviada
- Con un escenario aprobado o enviado, los demás quedan bloqueados: `GET /quotes/:id`, `GET /quotes/:id/export.xlsx`, `PATCH /quotes/:id`, `PATCH /scenarios/:id`, `POST /scenarios/:id/versions`, `POST /scenarios/:id/duplicate` y `POST /requests/:id/scenarios` responden 409 `SCENARIO_LOCKED` hasta revocar la aprobación. Un escenario que también fue aprobado o enviado (importación histórica) sigue abierto.
- `POST /quotes/{quoteVersionId}/send`
- `POST /quotes/{quoteVersionId}/wetravel` — crea en WeTravel la liga de pago de la propuesta ganadora (solicitud `WON` y esta versión como ganadora). Solo el cotizador asignado o el coordinador. Responde `{wetravelUrl}`; `GET /requests/{id}` trae `wetravelUrl`. Errores: 403 si no es la ganadora, 409 `WETRAVEL_EXISTS` si ya hay liga, 400 si la cotización tiene avisos, 502 si WeTravel falla, 503 sin `WETRAVEL_API_KEY`
- `GET|POST /quotes/{quoteVersionId}/shares`, `DELETE /quotes/{quoteVersionId}/shares/{shareId}` — liga para el colegio. Crear: `{days}` (1 a 90, por omisión 30), solo el cotizador asignado o el coordinador, con la versión autorizada o enviada y la solicitud en cotización, enviada o ganada. Responde `{id, token, expiresAt}`: el token se muestra **una sola vez** (se guarda solo su SHA-256). Listar no devuelve tokens; trae vistas y última vista. Revocar es inmediato. Auditoría `proposal.share_created|share_revoked` sin el token
- `GET /public/proposals/{token}` — **público** (sin sesión), 30 por minuto por IP. Devuelve la misma propuesta sin costos que la vista de impresión, sin ids internos, más `expiresAt`. Cualquier falla (token mal formado, desconocido, caducado, revocado, versión ya no autorizada o solicitud cerrada) es el mismo 404
- `POST /quotes/{quoteVersionId}/documents`
- `GET /quotes/{quoteVersionId}/documents`

### Resultado y reportes
- `GET /reports/versions?status=IN_REVIEW|APPROVAL|SENT|WON` — `WON` = «Propuestas vendidas» (la versión vendida de cada solicitud, con fecha de venta `closedAt` y liga WeTravel); cada fila trae `request.version` y `request.canRecordOutcome` para marcar Vendida/Perdida desde «Propuestas enviadas»; `APPROVAL` = bandeja de «Aprobaciones» (en revisión + autorizadas), con escenario, chaperones, total del grupo, firmas dadas desde la última devolución y `marginRate` solo para roles que ven costos; pantallas «Aprobaciones» y «Propuestas enviadas»: versiones de las oficinas que el usuario puede ver (hasta 200, las más recientes), con precio por estudiante al cliente (nunca costos), quién preparó, fecha y medio del último envío, estado de la solicitud y `signatures`/`signaturesNeeded` (1 o 2) y `canApprove` (misma regla que autorizar: «Autorizar viaje» y no haber firmado ya en esta ronda)
- `GET /reports/summary?officeId&from&to&basis=CREATED|DEPARTURE` — pantalla «Reportes»: una fila por solicitud (sin borradores ni archivadas) cuya fecha de solicitud o de salida cae en el periodo (por omisión el año en curso, base solicitud), con oficina, país, fechas, estado, etapa alcanzada, motivo de pérdida, alumnos y venta del grupo en MXN (versión vendida o la más avanzada; `null` si no hay tipo de cambio a MXN, nunca se infiere). Solo para quien tiene «Coordinador de oficina» o «Auditor» (403 fuera de su alcance). `commissionMxn` y `suppliers` (costo por proveedor en MXN, tomado del nombre de la tarifa en cada concepto; «Sin proveedor» si se capturó a mano) solo donde el rol ve costos. Hasta 3 000 filas (`truncated`)
- `GET /reports/financial.xlsx?officeId&from&to` — reporte financiero interno: viajes ganados por fecha de salida (por omisión el año en curso) con precio, venta, costo, comisión y % por viaje, más totales por moneda (no se convierten). Solo oficinas donde el rol tiene «Descarga Excel interno»; 403 fuera de ellas. Auditado como `report.financial_exported` con el periodo y el número de filas
- `GET /integrations` — solo administrador del sistema: qué conectores están configurados (Google, correo, IA de hojas, WeTravel, Wissify), nunca las llaves
- `POST /requests/{requestId}/outcome/accept`
- `POST /requests/{requestId}/outcome/reject`
- `POST /requests/{requestId}/outcome/expire`
- `GET /reports/pipeline`
- `GET /reports/conversion`
- `POST /exports`

### Integraciones
- `GET /integrations`
- `POST /integrations/{provider}/test`
- `POST /integrations/{provider}/sync`
- `GET /integrations/jobs/{jobId}`
- `POST /webhooks/{provider}` (validación de firma requerida)

### Tareas programadas
- `POST /official-rates/banxico` (administrador del sistema): publica los tipos del día (USD, EUR, GBP, JPY de Banxico; CHF del BCE).
- `POST /cron/daily` (sin sesión; header `X-Cron-Secret`): Banxico y correo diario de pendientes atrasados (uno por persona, una vez al día). 404 si no hay `CRON_SECRET`.
- `GET|PUT /settings/alerts`: umbrales en días (sin cotizar, autorización pendiente, enviada sin respuesta, anticipación de pagos); escribir solo administrador del sistema, auditado. `GET /dashboard` incluye `alerts` del usuario.

### Propuesta y colegio (2026-10-28)
- `GET /quotes/{id}/proposal/cover`, `GET /public/proposals/{token}/cover`: foto del destino (imagen adjunta elegida en la cotización).
- (2026-11-13) `GET /quotes/{id}/proposal/photos/{n}`, `GET /public/proposals/{token}/photos/{n}`: foto n de la propuesta (0 = portada); la propuesta trae `photos` (cuántas), `photoCredits` e `itineraryUrl`. `PATCH /quotes/{id}` acepta `photoIds` (máx. 5, imágenes de la solicitud; la primera es la portada), `extraIncludes` y `wetravelTrip` (`{uuid?, title, url}` de wetravel.com, o null).
- (2026-12-01) `PATCH /quotes/{id}` acepta `links` (máx. 6 `{title, url}` https; `[]` las quita), `includesNote` y `exclusionsNote` (párrafo libre de hasta 2,000 caracteres bajo cada lista, o null). La propuesta (interna y pública) trae `links`, `includesNote` y `exclusionsNote`. Campos agregados: entran al hash de aprobación solo si tienen valor, así las aprobaciones anteriores no cambian.
- (2026-11-13) `GET /stock-photos?q=&page=`: búsqueda en Pixabay (503 `STOCK_OFF` sin llave). `POST /requests/{id}/attachments/stock` `{photoId}`: copia la foto a los archivos con su crédito (mismo permiso que adjuntar). Un archivo que es foto de una propuesta no se borra (409). (2026-12-01) `POST /requests/{id}/attachments/from-link` `{url}`: copia una foto propuesta por «Leer liga» (misma protección SSRF, solo JPG/PNG por firma, 3 MB, 10 s); crédito = el sitio. Errores `LINK_READ` (400).
- (2026-11-13) `GET /proposal-items`, `POST /proposal-items`, `PATCH /proposal-items/{id}`: catálogo «Incluye / No incluye» de la agencia; leer cualquiera (solo activos), escribir solo administrador del sistema, auditado (`proposal_item.*`). Los escenarios nuevos sin plantilla traen marcadas las frases «Siempre marcado».
- (2026-11-13) `GET /wetravel/trips?q=`, `GET /wetravel/trips/{uuid}/itinerary`: viajes de la cuenta WeTravel de EE y su itinerario como días de la propuesta; 503 sin llave u otra agencia, 502 con el motivo si WeTravel rechaza.
- `POST /public/proposals/{token}/accept` (sin sesión, 5/min): `{signerName, signerRole, accepted: true}`. Solo versión enviada con solicitud en "Enviada"; registra nombre, cargo, fecha, IP y navegador (append-only), marca la solicitud ganada y avisa al equipo. 409 si ya tiene respuesta.
- `GET /requests/{id}/wetravel/balances`: precio, pagado y saldo por estudiante del viaje de WeTravel de la propuesta vendida (en vivo; nada se guarda). Responde `{ tripUuid, currency, orders: [{ students, count, payer, price, paid, balance }] }`, montos en centavos.
- (2026-12-01) `GET /quotes/{id}/wetravel/trip`: resumen de lo que se manda a WeTravel (`mode` create/update, título, fechas, destino, moneda, precio y depósito en unidades, pagos, cupo, fotos, días, renglones Incluye/No incluye). `POST /quotes/{id}/wetravel/trip`: crea el viaje en WeTravel (`POST /v3/trips`) o, si la solicitud ya tiene uno, lo actualiza (`PATCH /v3/trips/{uuid}`) con esta versión; responde `{wetravelTripUrl, wetravelTripVersionId}` y `GET /requests/{id}` los trae. Solo súper admin o «Autorizar viaje» de la oficina; versión `APPROVED` o `SENT`. Errores: 403, 400 si hay avisos o WeTravel rechaza los datos, 502 si WeTravel falla, 503 sin llave. Auditado `request.wetravel_trip` / `request.wetravel_trip_update`.
- `GET /quotes/{id}/compare`: cambios contra la versión anterior del mismo escenario.
- `GET /schools`, `GET /schools/detail?officeId&key`, `POST /schools/contacts`, `DELETE /schools/contacts/{id}`: Clientes (agrupa por nombre del cliente normalizado, por oficina). `PUT /schools/client` guarda la pestaña Datos (razón social, RFC, tipo, dirección, notas, activo); sin `key` crea un "Nuevo cliente" (409 si ya tiene ficha). Requiere Crear/Editar del rol en la oficina; auditado solo con nombres de campo. `wissifyId`/`wissifySyncedAt` son de solo lectura hasta la integración con Wissify. `DELETE /schools/client?officeId&key` (solo administrador del sistema): borra un cliente sin ninguna solicitud (incluye archivadas y borradores) junto con sus contactos; 409 `IN_USE` si tiene solicitudes; auditado.
- `GET /suppliers` (roles que ven costos internos), `POST /suppliers`, `PATCH /suppliers/{id}`, `POST /suppliers/{id}/rates`, `PATCH /supplier-rates/{id}`, `POST /suppliers/{id}/contacts`, `DELETE /supplier-contacts/{id}` (solo administrador del sistema, auditado); `DELETE /suppliers/{id}` (solo administrador del sistema): borra un proveedor que ninguna cotización usó, con sus tarifas y contactos; 409 `IN_USE` si alguna lo usa; auditado. Para el administrador `GET /suppliers` incluye `quotesEver`. `GET /suppliers/{id}/usage` (conceptos de cotización que tomaron al proveedor, solo de oficinas cuyos costos ve el usuario). El proveedor guarda razón social, RFC, sitio web y `wissifyId`/`wissifySyncedAt` (solo lectura): catálogo de proveedores/DMC y tarifas; el editor copia la tarifa al concepto (`costSource` = proveedor). Cada concepto admite `note` (texto interno opcional, máx. 300; va al Excel interno, nunca a la propuesta).
- `GET /settings/goals/{año}` y `PUT /settings/goals/{año}` (solo administrador del sistema, auditado): meta anual de venta en MXN por oficina, `{ "<officeId>": "5500000" }`. `GET /dashboard/executive` agrega `goals: { year, offices: [{ id, code, name, goalMxn, wonMxn, progress, withoutRate }] }` del año de `to`, solo oficinas del alcance con meta; `wonMxn` suma ganadas por fecha de cierre con su precio en MXN, y `withoutRate` cuenta las ganadas en otra moneda sin tipo de cambio a MXN (no se infiere).

### Agencia y marca (2026-10-28)
- `GET /agency/brand`: marca de la agencia del usuario (`AgencyBrand`: nombre, nombre visible, colores, pie de propuesta, remitente, dominio propio, `logoUrl`).
- `PUT /agency/brand` (administrador del sistema): `AgencyBrandingInput`; `null` = valor por defecto de Xplore Together. Dominio repetido → 409. Auditado `agency.brand_updated`.
- `PUT /agency/logo` (administrador del sistema): `{ fileName, fileBase64 }`, PNG o JPG comprobado por bytes, máx. 512 KB. `DELETE /agency/logo` lo quita. Auditados.
- `GET /agencies/{id}/logo` (público): la imagen, con `nosniff` y caché de un día; la URL cambia al cambiar el logo.
- `GET /branding` (público): marca del dominio desde el que se abre la página (`X-Forwarded-Host`), EE si ningún dominio coincide; sin pie ni remitente.
- `GET /agencies`, `POST /agencies` (`CreateAgency`: agencia, dominios de Google, primera oficina y su administrador del sistema; copia el catálogo de rubros de EE) y `PATCH /agencies/{id}` (`UpdateAgency`: nombre, dominios, activa). Solo administradores del sistema de EE (`/me` → `platformAdmin`). Desactivar cierra las sesiones de la agencia; EE no se puede desactivar.
- `GET /auth/google/login` abierto desde el dominio propio de una agencia usa `https://{dominio}/api/v1/auth/google/callback` y regresa a ese dominio.
- La propuesta (`/quotes/{id}/proposal` y la liga pública) incluye `brand` (nombre, logo, pie, colores) de la agencia de la solicitud.

## Contratos de referencia
### Crear solicitud
```json
{
  "groupName": "Verano Grupal UK 2027",
  "officeId": "uuid",
  "departureDate": "2027-07-01",
  "returnDate": "2027-07-21",
  "city": "Londres y Oxford",
  "countryCode": "GB",
  "participants": 20,
  "chaperones": 2,
  "staff": 0,
  "budget": { "amount": "5150.00", "currency": "GBP", "basis": "PER_PARTICIPANT" },
  "contactName": "Mtra. Claudia Morales",
  "contactEmail": "cmorales@colegio.example",
  "commercialNotes": "Cliente recurrente (interno)",
  "specifications": { "accommodation": "Residencia", "included": "Seguro\nKit EE", "notIncluded": "Visas", "extra": "Rango de edad: 14 a 18 años" }
}
```
`contactName`, `contactEmail` y `commercialNotes` son opcionales; la auditoría solo anota que cambiaron. En `specifications`, `included` y `notIncluded` llevan un servicio por línea y `extra` un "Nombre: valor" por línea.

### Aprobar versión
```json
{
  "decision": "APPROVE",
  "comment": "Revisada conforme a política comercial",
  "expectedCalculationHash": "sha256:..."
}
```

### Enviar versión
```json
{
  "recipients": ["contact@example.com"],
  "channel": "EMAIL",
  "documentIds": ["uuid"]
}
```
El servidor verifica permiso, aprobación vigente, hash, destinatarios y documentos permitidos antes de aceptar.

## Integración futura XploreTogether
Evento/operación sugerida: `proposal.accepted` con `requestId`, `scenarioId`, `quoteVersionId`, folio, destino, fechas, cantidades, moneda, precio final aprobado y referencias documentales. Evitar transferir costes internos si el receptor no los necesita. Contrato versionado y consentimiento/permisos de datos requeridos.

## Histórico (2026-10-28, solo administrador del sistema)
- `POST /history/preview` `{fileName, fileBase64}`: lee un Excel de cotización EE (pestañas "Consolidado" y "Opción N") por sus etiquetas, sin IA; devuelve grupo, cliente, destino, fechas, staff, opciones (moneda, TC a MXN, participantes, % comisión, precio final) y la oficina que coincide por nombre. No guarda nada.
- `POST /history` (`ImportHistory`): crea la solicitud cerrada (WON/LOST/SENT) con una versión enviada por opción. 409 `HISTORY_DUPLICATE` si ya existe (misma oficina, grupo, cliente y fecha de salida). Audita `request.history_imported`.

## Correos al colegio (2026-10-28)
- `POST /quotes/{id}/send` acepta `emailClient: true` y `message`: con canal EMAIL y `recipients` como lista de correos, crea una liga para el colegio de 30 días y manda el correo con plantilla de marca dentro de la misma transacción (502 si falla el SMTP y no se registra nada). Audita `quote.emailed` (solo conteo).
- `POST /requests/{id}/payment-reminder`: solicitud ganada; manda al colegio el siguiente pago del plan. Vendedor, cotizador asignado o coordinador. Audita `request.payment_reminder_sent`.
- `POST /cron/daily` además manda un recordatorio por pago que vence dentro de "Recordatorio de pagos" (días, en Administración), una sola vez por pago, a los correos del último envío por correo de la propuesta ganadora.

## Seguridad de endpoints
- AuthN obligatoria; AuthZ por endpoint y recurso.
- Validación de entrada/salida.
- Rate limits, logs redactados y correlation IDs.
- No aceptar campos de rol, oficina autorizada o usuario creador desde el cliente sin validación.
