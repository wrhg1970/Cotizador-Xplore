# Modelo de datos (PostgreSQL / Prisma)

## Entidades principales
- `Agency` (tabla `agencies`, 2026-10-28, base multi-agencia): agencia de viajes que usa el cotizador (código único, nombre, activa). Estudiantes Embajadores tiene id fijo `00000000-0000-4000-8000-0000000000ee` (`EE_AGENCY_ID`) y la migración `20261028190000_agencies` le asignó todo lo existente. Cuelgan de ella: `Office`, `User`, `RolePolicy`, `OfficialRate`, `ConceptTemplate`, `Supplier`, `AppSetting` y `AuditLog.agency_id`; lo demás (solicitudes, colegios, plantillas, metas por oficina) cuelga de la oficina. Reversión manual: `packages/db/prisma/rollback/20261028190000_agencies.sql` (solo mientras exista una agencia). Marca (migración `20261028200000_agency_branding`): nombre visible, colores `#RRGGBB` (CHECK), pie de propuesta, remitente de correo, dominio propio único y logo `bytea` PNG/JPG ≤ 512 KB (CHECK); todo nulo = marca Xplore Together.
- `User`: identidad Google, nombre, email (único global: una cuenta pertenece a una sola agencia), estado, agencia.
- `Office`: oficina y configuración; código único por agencia.
- `UserOfficeRole`: usuario, oficina, rol y permisos. Un trigger impide asignar a un usuario una oficina de otra agencia.
- `TravelRequest`: grupo, destino, fechas, cantidades, presupuesto, moneda, estado, solicitante y responsable.
- `RequestComment`, `ActivityEvent`.
- `RequestAttachment` (2026-10-28): archivo en Postgres (`bytea`, máx. 3 MB por CHECK), nombre, tipo detectado, tamaño y quién lo subió.
- `RequestMember` (2026-10-28): equipo de la solicitud (`COMMERCIAL` único por índice parcial, `SUPPORT`).
- `QuoteScenario`: escenario de una solicitud y descripción.
- `QuoteVersion`: snapshot/versionado de datos y cálculo, moneda, FX, estado, totales, creador, hash.
- `ConceptTemplate`: catálogo de rubros de la hoja EE (nombre, bloque/categoría, base, interno, cantidad = días del viaje, orden, activo). Los escenarios nuevos copian los rubros base con costo cero; cambiar el catálogo no toca cotizaciones existentes.
- `QuoteVersion` (Sprint B): `payment_plan` (JSON validado), `students_per_free_place`, `free_place_benefit`, `itinerary` (JSON), `exclusions`. El calendario de pagos se calcula, no se guarda.
- `QuoteVersion.free_course_by_ratio` (2026-11-06, aditiva): las gratuidades por ratio descuentan el curso del chaperón; `false` en versiones que ya estaban en autorización/aprobadas/enviadas al migrar, para no mover su precio.
- `ProposalItem` (2026-11-13, aditiva): catálogo por agencia de frases «Incluye» / «No incluye» (`excluded`), con «Siempre marcado» (`is_default`), orden y activo; 5 frases de «No incluye» de arranque por agencia. `QuoteVersion.extra_includes` y `QuoteTemplate.extra_includes` guardan las frases de «Incluye» elegidas (se agregan a las que salen de los conceptos con precio).
- `QuoteVersion.photo_ids` (2026-11-13, aditiva): hasta 5 fotos (adjuntos imagen de la misma solicitud), la primera también en `cover_attachment_id`. `RequestAttachment.credit`: crédito de fotos de Pixabay. `QuoteVersion.wetravel_trip` (JSONB): viaje de WeTravel ligado (uuid, título, url).
- `TravelRequest.wetravel_trip_uuid` (único), `wetravel_trip_url`, `wetravel_trip_version_id` (2026-12-01, aditiva): viaje creado en WeTravel desde la cotización autorizada; uno por solicitud y la versión que se publicó por última vez.
- `QuoteTemplate`: plantilla por oficina con conceptos (JSON), % de comisión, itinerario, «no incluye» y condiciones; sin tipos de cambio ni fechas de pago.
- `RolePolicy` (Sprint C; por agencia desde 2026-10-28, PK `(agency_id, role)`): permisos configurables por rol (`all_offices`, `view_internal_costs`, `export_internal_xlsx`, `approval_limit_mxn`). Valores iniciales = reglas fijas anteriores; `SYSTEM_ADMIN` no tiene fila (siempre abarca toda su agencia); el Excel interno exige ver costos (constraint).
- `QuoteLine`: concepto, cantidad, unidad, coste unitario, moneda, regla de reparto, flags de visibilidad.
- `FormulaSet`, `FormulaRule`: reglas versionadas, vigencia y definición validada.
- `Approval`: decisión, aprobador, fecha, comentarios y hash de versión aprobada.
- `Document`: tipo, storage key, checksum, versión y metadatos.
- `ProposalDelivery`: versión enviada, destinatarios, canal, fecha, resultado.
- Resultado con el cliente: columnas de `TravelRequest` (`won_version_id` único, `lost_reason`, `closed_at`), con CHECKs `WON` ⇔ versión ganadora y `LOST` ⇒ motivo. Sustituye a la tabla `ProposalOutcome` prevista.
- `TravelRequest.archived_at` (2026-11-05): archivada. Solo una archivada se puede borrar definitivamente (`DELETE /requests/{id}`); en esa transacción `SET LOCAL ee.purge = 'on'` permite el DELETE en `quote_reviews` y `proposal_acceptances`, que siguen siendo append-only en cualquier otro caso. `audit_logs` nunca se borra.
- `ProposalShare` (tabla `proposal_shares`, 2026-10-28): ligas para el colegio por versión: hash SHA-256 del token (único), caducidad, revocación, vistas y última vista, quién la creó. El token en claro nunca se guarda.
- `OfficialRate` (tabla `official_rates`, 2026-10-28): tipos de cambio oficiales EE (de, a, tasa, fecha, fuente, quién publicó). Append-only por trigger; el vigente por par es el más reciente. Las cotizaciones copian el valor a `quote_fx_rates`, así que publicar uno nuevo no cambia nada existente.
- `TravelRequest.specifications` (JSON, 2026-10-28): especificaciones del viaje validadas con `TripSpecs` (alojamiento, escuela receptora, cursos, traslados y alimentación, vuelos y excursiones, seguro y accesibilidad, no incluidos; desde 2026-10-29 también plan de alimentación, incluidos y campos adicionales, sin migración por ser JSON).
- `TravelRequest.contact_name`, `contact_email`, `commercial_notes` (2026-10-29, migración aditiva `request_contact`): contacto de la escuela y comentarios comerciales internos de la nueva solicitud en 3 pasos.
- `Supplier` / `SupplierRate` (tablas `suppliers`, `supplier_rates`, 2026-10-28): catálogo de proveedores/DMC con contacto y tarifas (concepto, bloque, costo unitario decimal ≥ 0, moneda, vigencia). Interno. Agregar una tarifa a una cotización copia los valores a la línea; editar la tarifa no cambia cotizaciones existentes.
- `IntegrationConnection`, `IntegrationJob`, `WebhookEvent`, `ExternalReference`.
- `AuditLog`: actor, acción, entidad, entityId, timestamp, correlationId, diff redactado y `office_id`. `office_id` lo llena un trigger `BEFORE INSERT` a partir de la entidad (solicitud, versión, plantilla, oficina, rol de usuario); nulo = evento de toda la agencia (inicio de sesión, permisos, catálogo). `agency_id` lo llena el mismo trigger desde la oficina o, si no hay, desde el actor; los procesos programados lo pasan explícito; nulo = evento de plataforma (login rechazado). La tabla es append-only (trigger que impide UPDATE/DELETE).

## Reglas de almacenamiento
- IDs UUID.
- Importes en `Decimal`/`NUMERIC`, no float.
- Fechas almacenadas en UTC; mostrar zona horaria configurada.
- Guardar snapshot JSON validado de inputs, líneas, reglas y resultado, además de tablas normalizadas.
- Índices en folio, oficina, estado, fecha, grupo, país y relaciones de integración.
- Restricciones de FK y checks para cantidades/precios.
- Soft delete solo donde tenga sentido; auditoría no se borra por UI.
- Los documentos viven en object storage privado; en DB se guarda key, checksum y permisos/metadatos, no binario.
- `QuoteVersion` es inmutable una vez enviada; cambios posteriores crean nueva versión.

## Esquema conceptual de relaciones
```text
Agency 1---* Office, User, RolePolicy, OfficialRate, ConceptTemplate, Supplier, AppSetting
Office 1---* UserOfficeRole *---1 User
Office 1---* TravelRequest *---1 User (requester)
TravelRequest 1---* QuoteScenario 1---* QuoteVersion
QuoteVersion 1---* QuoteLine
QuoteVersion 1---* Approval
QuoteVersion 1---* Document
QuoteVersion 1---* ProposalDelivery
TravelRequest 0..1---0..1 QuoteVersion (won_version_id, ganadora)
TravelRequest 1---* ActivityEvent / AuditLog
IntegrationConnection 1---* IntegrationJob
```

## Índices/constraints sugeridos
- `TravelRequest.folio` UNIQUE.
- `(office_id, status, created_at)` para bandejas.
- `(scenario_id, version_number)` UNIQUE.
- `Approval` debe referir hash exacto de `QuoteVersion`.
- Unicidad de propuesta ganadora por request mediante transacción y constraint apropiada.
- `ExternalReference(provider, external_id, entity_type)` UNIQUE.
- `WebhookEvent(provider, event_id)` UNIQUE.
