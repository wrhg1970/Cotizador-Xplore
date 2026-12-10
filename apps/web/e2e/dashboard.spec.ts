import { expect, test } from '@playwright/test';
import { newOffice, prisma, userWithSession } from './seed';

test.afterAll(() => prisma.$disconnect());

test('"Mi trabajo" lists what is waiting on the user and links to it', async ({ browser }) => {
  const office = await newOffice();
  const advisor = await userWithSession(office.id, 'ADVISOR', 'Ana');
  const quoter = await userWithSession(office.id, 'QUOTER', 'Quique');
  const folio = `EE-2027-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const req = await prisma.travelRequest.create({
    data: {
      folio,
      officeId: office.id,
      requesterId: advisor.user.id,
      assigneeId: quoter.user.id,
      status: 'QUOTING',
      groupName: 'Tablero Roma 2027',
      city: 'Roma',
      countryCode: 'IT',
      departureDate: new Date('2027-03-19'),
      returnDate: new Date('2027-03-25'),
      participants: 10,
    },
  });

  const ctx = await browser.newContext();
  await ctx.addCookies([quoter.cookie]);
  const page = await ctx.newPage();
  await page.goto('/');
  await expect(page).toHaveURL(/\/inicio$/);
  // Filas (Will, 2026-12-09): one table row per request, its stage and the next step in words.
  const card = page.getByRole('row', { name: `${folio} Tablero Roma 2027` });
  await expect(card).toContainText('Solicitada');
  await expect(card).toContainText('Arma los escenarios');
  await page.getByRole('button', { name: 'Participando (0)' }).click();
  await expect(card).toBeHidden();
  await page.getByRole('button', { name: /^Pendientes/ }).click();
  await page.getByRole('searchbox', { name: 'Buscar' }).fill(folio.toLowerCase());
  await expect(card).toBeVisible();
  await page.getByRole('button', { name: 'Tarjetas comprimidas' }).click();
  await expect(card).toBeHidden();
  await expect(page.getByRole('article', { name: `${folio} Tablero Roma 2027` })).toBeVisible();
  await page.getByRole('button', { name: 'Filas' }).click();
  // The office table lives only in the Por oficina tab, which hides the list, search and view switch.
  await expect(page.getByRole('region', { name: 'Solicitudes por oficina' })).toBeHidden();
  await page.getByRole('button', { name: 'Por oficina' }).click();
  await expect(card).toBeHidden();
  await expect(page.getByRole('searchbox', { name: 'Buscar' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Tarjetas comprimidas' })).toBeHidden();
  await expect(page.getByRole('row', { name: `${office.code} Oficina E2E` })).toHaveText(
    `${office.code} Oficina E2E001000000—`, // Borrador, Por asignar, En cotización, Por aprobar, Aprobada, Enviada…
  );
  // Only offices with Borrador / Por asignar / En cotización; the button and the picker widen or narrow it.
  const byOffice = page.getByRole('region', { name: 'Solicitudes por oficina' });
  await byOffice.getByRole('button', { name: 'Ver todas las oficinas' }).click();
  await byOffice.getByRole('button', { name: 'Solo oficinas activas' }).click();
  await byOffice.getByRole('combobox').selectOption(office.id);
  await expect(byOffice.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: /^Pendientes/ }).click();
  await card.getByRole('link', { name: 'Cotizar' }).click();
  await expect(page).toHaveURL(new RegExp(`/solicitudes/${req.id}$`));
  await ctx.close();
});

test('system admin changes a role policy and creates an office', async ({ browser }) => {
  const office = await newOffice();
  const admin = await userWithSession(office.id, 'SYSTEM_ADMIN', 'Sofía');
  const ctx = await browser.newContext();
  await ctx.addCookies([admin.cookie]);
  const page = await ctx.newPage();
  await page.goto('/administracion?t=permisos');

  const limit = page.getByLabel('Tope de autorización en pesos');
  await limit.fill('750000');
  await limit.blur();
  await expect(page.getByRole('status')).toHaveText('Permisos de Autorizar viaje guardados');
  await expect(limit).toHaveValue('750000.00');
  // Restore: policies are global.
  await limit.fill('');
  await limit.blur();
  await expect(limit).toHaveValue('');

  const code = `E2E${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  await page
    .getByRole('navigation', { name: 'Configuración' })
    .getByRole('link', { name: 'Oficinas' })
    .click();
  const offices = page.getByRole('region', { name: 'Oficinas', exact: true });
  await offices.getByRole('button', { name: '+ Agregar oficina' }).click();
  await offices.getByLabel('Código').fill(code);
  await offices.getByLabel('Nombre', { exact: true }).fill('Oficina Monterrey');
  await page.getByRole('button', { name: 'Crear oficina' }).click();
  await expect(page.getByRole('status')).toHaveText(`Oficina ${code} creada`);
  const row = page
    .getByRole('region', { name: 'Oficinas', exact: true })
    .getByRole('row', { name: new RegExp(code) });
  await expect(row).toContainText('Oficina Monterrey');

  // Edit, deactivate and, since it is empty, delete.
  await row.getByRole('button', { name: `Editar ${code}` }).click();
  const edit = page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Guardar', exact: true }) });
  await edit.getByLabel('Nombre').fill('Monterrey Centro');
  await edit.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(`Oficina ${code} guardada`);
  await expect(row).toContainText('Monterrey Centro');
  await row.getByLabel(`Más acciones de ${code}`).click();
  await row.getByRole('button', { name: `Desactivar ${code}` }).click();
  await expect(row).toContainText('Desactivada');
  page.once('dialog', (d) => void d.accept());
  await row.getByRole('button', { name: `Borrar ${code}` }).click();
  await expect(page.getByRole('status')).toHaveText(`Oficina ${code} borrada`);
  await expect(page.getByRole('row', { name: new RegExp(code) })).toHaveCount(0);
  await ctx.close();
});

test('executive dashboard: office admins see the indicators, advisors get no link', async ({ browser }) => {
  const office = await newOffice();
  const admin = await userWithSession(office.id, 'OFFICE_ADMIN', 'Olga');
  const advisor = await userWithSession(office.id, 'ADVISOR', 'Ana');
  const ctx = await browser.newContext();
  await ctx.addCookies([advisor.cookie]);
  const page = await ctx.newPage();
  await page.goto('/inicio');
  await expect(page.getByRole('link', { name: 'Inicio' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Dashboard ejecutivo' })).toHaveCount(0);
  await ctx.clearCookies();
  await ctx.addCookies([admin.cookie]);
  await page.goto('/inicio');
  await page.getByRole('link', { name: 'Dashboard ejecutivo' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard ejecutivo' })).toBeVisible();
  await expect(page.getByLabel('Indicadores')).toContainText('Tasa de aceptación');
  await page.getByRole('tab', { name: 'Embudo' }).click();
  await expect(page.getByRole('heading', { name: 'De nueva solicitud a propuesta vendida' })).toBeVisible();
  await expect(page.getByLabel('Indicadores')).toHaveCount(0);
  await page.getByLabel('Creadas desde').fill('2020-01-01');
  await page.getByLabel('hasta', { exact: true }).fill('2020-12-31');
  await page.getByRole('button', { name: 'Aplicar' }).click();
  await page.getByRole('tab', { name: 'Resumen' }).click();
  await expect(page.getByLabel('Indicadores')).toContainText('Solicitudes recibidas0');
  await page.getByRole('tab', { name: 'Expedientes' }).click();
  await expect(page.getByText('No hay solicitudes en el periodo.')).toBeVisible();
  await ctx.close();
});
