'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { LogOut, Menu, PanelLeftClose, PanelLeftOpen, UserRound, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { api } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/components/user-provider';
import { NAVIGATION } from './nav';
import { ThemeToggle } from './theme-toggle';

const SIDEBAR_VISIBLE_KEY = 'tienda3d:sidebar-visible';

function visibleItems(permissions: string[]) {
  return NAVIGATION.map((group) => ({
    ...group,
    items: group.items.filter(
      (item) => !item.permissions || item.permissions.some((p) => permissions.includes(p)),
    ),
  })).filter((g) => g.items.length > 0);
}

/** Contadores junto a una entrada del menú, por su href (p. ej. pedidos web para atender). */
export type NavBadges = Record<string, number>;

function SidebarContent({ onNavigate, badges }: { onNavigate?: () => void; badges: NavBadges }) {
  const user = useCurrentUser();
  const pathname = usePathname();
  const groups = visibleItems(user.permissions);

  return (
    <>
      <div className="flex h-16 items-center gap-2 border-b px-6">
        <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground font-bold">
          P
        </div>
        <div>
          <div className="text-sm font-semibold">Tienda Plastik</div>
          <div className="text-xs text-muted-foreground">Cotizador & costeo</div>
        </div>
      </div>
      <nav className="flex-1 space-y-6 overflow-y-auto p-4">
        {groups.map((group) => (
          <div key={group.label}>
            <h3 className="mb-2 px-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {group.label}
            </h3>
            <ul className="space-y-1">
              {group.items.map((item) => {
                const isActive =
                  pathname === item.href || (!item.exact && pathname.startsWith(`${item.href}/`));
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      className={cn(
                        'flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors',
                        isActive
                          ? 'bg-secondary text-secondary-foreground font-medium'
                          : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="flex-1">{item.label}</span>
                      {!!badges[item.href] && (
                        <span
                          className="rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground"
                          title={`${badges[item.href]} para atender`}
                        >
                          {badges[item.href]}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </>
  );
}

function UserMenu() {
  const user = useCurrentUser();
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  const handleLogout = async () => {
    setLoading(true);
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      router.replace('/login');
      router.refresh();
    }
  };

  return (
    <div className="flex items-center gap-3">
      {/* El perfil, con "Cambiar contraseña" (F26·1). */}
      <Link
        href="/perfil"
        title="Mi perfil"
        aria-label={`Mi perfil: ${user.name}`}
        className="flex items-center gap-2 rounded-md px-2 py-1 text-right hover:bg-accent hover:text-accent-foreground"
      >
        <span className="hidden sm:block">
          <span className="block text-sm font-medium leading-tight">{user.name}</span>
          <span className="block text-xs text-muted-foreground capitalize">{user.role}</span>
        </span>
        <UserRound className="h-5 w-5 sm:hidden" aria-hidden="true" />
      </Link>
      <Button
        variant="outline"
        size="sm"
        onClick={handleLogout}
        disabled={loading}
        aria-label="Salir"
      >
        <LogOut className="h-4 w-4" />
        <span className="hidden sm:inline">Salir</span>
      </Button>
    </div>
  );
}

export function AppShell({ children, badges = {} }: { children: ReactNode; badges?: NavBadges }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  // En desktop el sidebar arranca visible. La preferencia del usuario se
  // hidrata desde localStorage post-mount para evitar mismatch de SSR.
  const [desktopVisible, setDesktopVisible] = useState(true);

  useEffect(() => {
    const saved = localStorage.getItem(SIDEBAR_VISIBLE_KEY);
    if (saved === '0') setDesktopVisible(false);
  }, []);

  const toggleDesktop = () => {
    setDesktopVisible((prev) => {
      const next = !prev;
      localStorage.setItem(SIDEBAR_VISIBLE_KEY, next ? '1' : '0');
      return next;
    });
  };

  return (
    <div className="flex min-h-screen w-full bg-muted/40">
      {/* Desktop sidebar */}
      <aside
        className={cn(
          'hidden w-64 shrink-0 flex-col border-r bg-card md:flex',
          !desktopVisible && 'md:hidden',
        )}
      >
        <SidebarContent badges={badges} />
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-foreground/40" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-72 flex-col bg-card shadow-xl">
            <SidebarContent onNavigate={() => setMobileOpen(false)} badges={badges} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b bg-background/80 px-4 backdrop-blur md:px-6">
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            onClick={() => setMobileOpen((v) => !v)}
            aria-label={mobileOpen ? 'Cerrar menú' : 'Abrir menú'}
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="hidden md:inline-flex"
            onClick={toggleDesktop}
            aria-label={desktopVisible ? 'Ocultar menú' : 'Mostrar menú'}
            title={desktopVisible ? 'Ocultar menú' : 'Mostrar menú'}
          >
            {desktopVisible ? (
              <PanelLeftClose className="h-5 w-5" />
            ) : (
              <PanelLeftOpen className="h-5 w-5" />
            )}
          </Button>
          <div className="flex-1" />
          <ThemeToggle />
          <UserMenu />
        </header>
        <main className="flex-1 p-4 md:p-8">{children}</main>
      </div>
    </div>
  );
}
