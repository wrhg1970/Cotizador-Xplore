'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { api, isPublicPath } from './lib/api';
import type { Me } from './lib/types';
import { BrandColors, Logo } from './Logo';
import { LineIcon, type LineIconName } from './LineIcon';
import { brandName, useBrand } from './lib/useBrand';
import { isSystemAdmin, useMe } from './lib/useMe';
import { SimulatePicker, SimulationBar } from './SimulateUser';
import { Welcome } from './Welcome';
import { WorkNotifier } from './WorkNotifier';

const LEADS: string[] = ['OFFICE_ADMIN', 'AUDITOR', 'SYSTEM_ADMIN'];
const QUOTING: string[] = ['QUOTER', 'APPROVER', 'OFFICE_ADMIN', 'AUDITOR', 'SYSTEM_ADMIN'];
const ADMINS: string[] = ['OFFICE_ADMIN', 'SYSTEM_ADMIN'];
const CONFIG_PATHS = ['/usuarios', '/plantillas', '/rubros', '/incluye', '/administracion'];

interface Item {
  label: string;
  href: string;
  icon: LineIconName;
  /** Hidden unless the person holds one of these roles; the API enforces the same rule. */
  roles?: string[];
}

/** The three blocks Will asked for (2026-10-28), in his order. */
const groups = (me: Me | null): Item[][] => {
  const has = (roles: string[]) => !!me?.roles.some((r) => roles.includes(r.role));
  const settings = has(ADMINS) ? '/usuarios' : '/plantillas';
  const all: Item[][] = [
    [
      { label: 'Inicio', href: '/inicio', icon: 'home' },
      { label: 'Mi Dashboard', href: '/mi-dashboard', icon: 'board' },
      { label: 'Dashboard ejecutivo', href: '/tablero', icon: 'chart', roles: LEADS },
      { label: 'Solicitudes', href: '/solicitudes', icon: 'inbox' },
      { label: 'Cotizaciones', href: '/cotizaciones', icon: 'file' },
      { label: 'Aprobaciones', href: '/aprobaciones', icon: 'check' },
      { label: 'Propuestas enviadas', href: '/enviadas', icon: 'send' },
      { label: 'Propuestas vendidas', href: '/vendidas', icon: 'award' },
      { label: 'Reportes', href: '/reportes', icon: 'pie', roles: LEADS },
    ],
    [
      { label: 'Clientes', href: '/colegios', icon: 'users' },
      { label: 'Proveedores', href: '/proveedores', icon: 'truck', roles: QUOTING },
    ],
    [
      { label: 'Configuración', href: settings, icon: 'gear', roles: QUOTING },
      { label: 'Importar XLSX / IA', href: '/importar', icon: 'upload' },
    ],
  ];
  return all.map((g) => g.filter((i) => !i.roles || has(i.roles))).filter((g) => g.length);
};

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const bare = isPublicPath(pathname);
  const me = useMe();
  const brand = useBrand(bare);
  // Phones and tablets: the side menu folds behind "Menú".
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [pathname]);

  // "Configuración" stays lit on every one of its tabs (ConfigTabs).
  const current = (i: Item) =>
    (
      i.label === 'Configuración'
        ? CONFIG_PATHS.some((p) => pathname.startsWith(p))
        : pathname.startsWith(i.href)
    )
      ? 'page'
      : undefined;
  const initials = me?.name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    window.location.assign('/login');
  }

  if (bare)
    return (
      <>
        <BrandColors brand={brand} />
        <main className="bare">{children}</main>
      </>
    );
  return (
    <div className="app">
      <BrandColors brand={brand} />
      <aside className="side">
        <div className="side-head">
          <Link className="brand" href="/inicio">
            <span className="brand-chip">
              <Logo height={44} src={brand?.logoUrl} alt={brandName(brand)} />
            </span>
          </Link>
          <button
            type="button"
            className="menu-toggle"
            aria-expanded={menuOpen}
            aria-controls="menu-principal"
            onClick={() => setMenuOpen(!menuOpen)}
          >
            Menú
          </button>
        </div>
        <nav id="menu-principal" aria-label="Principal" className={menuOpen ? 'open' : undefined}>
          {groups(me).map((g, n) => (
            <ul key={n}>
              {g.map((i) => (
                <li key={i.label}>
                  <Link href={i.href} aria-current={current(i)}>
                    <LineIcon name={i.icon} />
                    {i.label}
                  </Link>
                </li>
              ))}
            </ul>
          ))}
          {/* Estilo A (Will, 2026-12-07): avisos, ayuda y la sesión al pie del menú, sin barra superior. */}
          <div className="side-foot">
            {me && !me.simulatedBy && isSystemAdmin(me) && <SimulatePicker />}
            {me && <WorkNotifier />}
            <Link href="/guia" aria-current={pathname.startsWith('/guia') ? 'page' : undefined}>
              <LineIcon name="help" />
              Ayuda
            </Link>
            {me && (
              <div className="me">
                <span className="avatar" aria-hidden="true">
                  {initials}
                </span>
                <span className="me-name">{me.name}</span>
                <button
                  type="button"
                  className="out"
                  onClick={logout}
                  aria-label="Cerrar sesión"
                  title="Cerrar sesión"
                >
                  <LineIcon name="out" />
                </button>
              </div>
            )}
          </div>
        </nav>
      </aside>
      <div className="content">
        {me?.simulatedBy && <SimulationBar me={me} />}
        {me && <Welcome me={me} />}
        <main>{children}</main>
      </div>
    </div>
  );
}
