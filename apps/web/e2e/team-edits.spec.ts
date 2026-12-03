import { expect, test } from '@playwright/test';
import { newOffice, prisma, userWithSession } from './seed';

test.afterAll(() => prisma.$disconnect());

/** Will (2026-12-03): the commercial executive edits the sheet; the quoter sees it in orange and accepts. */
test('commercial executive edits, quoter sees orange marks and accepts', async ({ browser }) => {
  const office = await newOffice();
  const advisor = await userWithSession(office.id, 'ADVISOR', 'Ana');
  const quoter = await userWithSession(office.id, 'QUOTER', 'Quique');
  // A role that sees costs; an advisor needs "Ver costos" in Administración to open the sheet.
  const commercial = await userWithSession(office.id, 'QUOTER', 'Daniela Hernandez');
  const req = await prisma.travelRequest.create({
    data: {
      folio: `EE-2027-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
      officeId: office.id,
      requesterId: advisor.user.id,
      assigneeId: quoter.user.id,
      status: 'QUOTING',
      groupName: 'Viaje Experiencia Milán',
      city: 'Milán',
      countryCode: 'IT',
      departureDate: new Date('2027-07-03'),
      returnDate: new Date('2027-07-17'),
      participants: 20,
    },
  });
  await prisma.requestMember.create({
    data: { requestId: req.id, userId: commercial.user.id, kind: 'COMMERCIAL' },
  });

  const qctx = await browser.newContext();
  await qctx.addCookies([quoter.cookie]);
  const qp = await qctx.newPage();
  await qp.goto(`/solicitudes/${req.id}`);
  await qp.getByLabel('Nombre del escenario').fill('Opción 1');
  await qp.getByLabel('Moneda de venta').selectOption('EUR');
  await qp.getByRole('button', { name: 'Crear escenario' }).click();
  await expect(qp).toHaveURL(/\/cotizaciones\//);
  const url = qp.url();
  await qp.getByLabel('Costo 1', { exact: true }).fill('1050');
  await qp.getByRole('button', { name: 'Guardar y calcular' }).click();
  await expect(qp.getByRole('region', { name: 'Totales del viaje' })).toContainText('Guardado');

  // The commercial executive changes a cost and adds an "Otro".
  const cctx = await browser.newContext();
  await cctx.addCookies([commercial.cookie]);
  const cp = await cctx.newPage();
  await cp.goto(url);
  await cp.getByLabel('Costo 1', { exact: true }).fill('1120');
  await cp.getByRole('button', { name: 'Agregar concepto: Conceptos por estudiante' }).click();
  const otro = cp.getByRole('textbox', { name: /^Concepto \d+$/ }).last();
  await expect(otro).toHaveValue('Otro');
  await otro.fill('Otro: propina guía local');
  const n = (await otro.getAttribute('aria-label'))!.replace('Concepto ', '');
  await cp.getByLabel(`Costo ${n}`, { exact: true }).fill('40');
  await cp.getByRole('button', { name: 'Guardar y calcular' }).click();
  await expect(cp.getByRole('region', { name: 'Totales del viaje' })).toContainText('Guardado');
  await expect(cp.getByRole('button', { name: 'Aceptar cambios' })).toBeHidden();
  await cctx.close();

  // The quoter sees the marks with the value before, and accepts them.
  await qp.reload();
  const banner = qp.getByRole('status').filter({ hasText: 'Daniela Hernandez' });
  await expect(banner).toContainText('cambió 1 concepto, agregó 1 concepto');
  const cost = qp.getByLabel('Costo 1', { exact: true });
  await expect(cost).toHaveClass(/team-edit/);
  await expect(cost).toHaveAttribute('title', /^Antes 1,050 · Daniela Hernandez/);
  await qp.locator('section', { has: banner }).first().screenshot({ path: 'test-results/team-edits.png' });
  await banner.getByRole('button', { name: 'Aceptar cambios' }).click();
  await expect(banner).toBeHidden();
  await expect(cost).not.toHaveClass(/team-edit/);
  await expect(cost).toHaveValue('1120');
  await qctx.close();
});
