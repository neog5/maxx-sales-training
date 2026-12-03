"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import HelpDialog from "@/components/HelpDialog";
import { displayName, initial } from "@/lib/people";
import { ROLE_LABELS, isAdmin } from "@/lib/roles";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/client";

// Where an admin can go. On phones these live in the ☰ side menu, which replaces the
// Courses / Admin links and the admin tabs (two rows of navigation).
const ADMIN_SECTIONS = [
  { href: routes.admin, label: "Dashboard" },
  { href: routes.people, label: "People" },
  { href: routes.trainingGroups, label: "Training groups" },
  { href: routes.adminCourses, label: "Manage courses" },
  { href: routes.insights, label: "Insights" },
];

// Someone else's profile (and their attempts) belongs under People; your own has no section.
function currentSection(pathname, viewerId) {
  const admin = ADMIN_SECTIONS.find(({ href }) => (href === routes.admin ? pathname === href : pathname === href || pathname.startsWith(`${href}/`)));
  if (admin) return admin.href;
  if (pathname.startsWith(routes.courses) || pathname.startsWith(routes.certificate(""))) return routes.courses;
  if (pathname.startsWith(routes.profile("")) && !pathname.startsWith(routes.profile(viewerId))) return routes.people;
  return "";
}

// `profile` is the signed-in viewer ({ id, full_name, role }) from requireViewer().
export default function TopNav({ profile }) {
  const router = useRouter();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const section = currentSection(pathname, profile?.id);
  const admin = isAdmin(profile?.role);
  const accountRef = useRef(null);
  const menuRef = useRef(null);
  const drawerRef = useRef(null);

  // The side menu is a native modal <dialog>: page behind is inert, Esc closes, focus stays inside.
  useEffect(() => {
    const drawer = drawerRef.current;
    if (!drawer) return;
    if (drawerOpen && !drawer.open) {
      drawer.showModal();
      drawer.querySelector(".nav-drawer__close")?.focus();
    } else if (!drawerOpen && drawer.open) {
      drawer.close();
    }
  }, [drawerOpen]);

  // Like YouTube: the bar slides away while scrolling down and comes back on any scroll up.
  useEffect(() => {
    let lastY = window.scrollY;
    let frame = 0;
    function onScroll() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const y = window.scrollY;
        if (y < 80) setHidden(false);
        else if (Math.abs(y - lastY) > 6) setHidden(y > lastY);
        lastY = y;
      });
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);

  // The account menu is a popover (Esc or a tap outside closes it). It sits in the top layer,
  // so place it under the avatar (under the bar on phones) just before it opens.
  function placeMenu() {
    const menu = menuRef.current;
    const account = accountRef.current;
    if (!menu || !account) return;
    const phone = window.matchMedia("(max-width: 760px)").matches;
    const anchor = (phone ? account.closest(".site-nav") : account).getBoundingClientRect();
    menu.style.top = `${anchor.bottom + 12}px`;
    menu.style.right = `${phone ? 18 : document.documentElement.clientWidth - anchor.right}px`;
  }

  async function signOut() {
    await createClient().auth.signOut();
    router.push(routes.login);
    router.refresh();
  }

  return (
    <header className={hidden && !menuOpen && !drawerOpen ? "site-nav is-hidden" : "site-nav"}>
      <div className="site-nav__inner">
        {admin && (
          <button type="button" className="site-nav__menu-button" aria-label="Open menu" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}>
            <span aria-hidden="true" />
          </button>
        )}
        <Link href={routes.courses} className="site-brand">
          <img className="site-brand__logo" src="/maxx-ortho-logo.png" alt="Maxx Orthopedics" />
          <span className="tp-display site-brand__title">Sales Training</span>
        </Link>

        <div className="site-nav__actions">
          {admin && (
            <nav className="site-nav__primary" aria-label="Primary navigation">
              <Link href={routes.courses} className={`site-nav__link ${pathname.startsWith(routes.courses) ? "is-active" : ""}`}>Courses</Link>
              <Link href={routes.admin} className={`site-nav__link ${pathname.startsWith(routes.admin) ? "is-active" : ""}`}>Admin</Link>
            </nav>
          )}
          <div className="site-nav__account" ref={accountRef}>
            <button
              type="button"
              className="site-nav__avatar"
              aria-label="Open profile menu"
              aria-expanded={menuOpen}
              popoverTarget="site-nav-menu"
              onClick={() => { if (!menuOpen) placeMenu(); }}
            >
              {initial(profile?.full_name)}
            </button>
            <div
              ref={menuRef}
              id="site-nav-menu"
              className="site-nav__menu"
              popover="auto"
              onToggle={(event) => setMenuOpen(event.currentTarget.matches(":popover-open"))}
            >
              <div className="site-nav__menu-name">
                <span>{displayName(profile)}</span>
                <small>{ROLE_LABELS[profile?.role] || "Learner"}</small>
              </div>
              {profile?.id && (
                <Link href={routes.profile(profile.id)} className="site-nav__menu-link" onClick={() => menuRef.current?.hidePopover()}>
                  <span aria-hidden="true">○</span> View profile
                </Link>
              )}
              <button type="button" className="site-nav__menu-link" onClick={() => { menuRef.current?.hidePopover(); setHelpOpen(true); }}>
                <span aria-hidden="true">?</span> Get help
              </button>
              <button type="button" className="site-nav__menu-link is-signout" onClick={signOut}>
                <span aria-hidden="true">↗</span> Sign out
              </button>
              <div className="site-nav__menu-version">v{process.env.NEXT_PUBLIC_APP_VERSION}</div>
            </div>
          </div>
        </div>
      </div>
      {helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} />}
      {/* Fills the screen in the top layer; a tap outside the panel lands on the dialog and closes it. */}
      {admin && (
        <dialog
          ref={drawerRef}
          className="nav-drawer"
          aria-label="Menu"
          onClose={() => setDrawerOpen(false)}
          onClick={(event) => { if (event.target === event.currentTarget) setDrawerOpen(false); }}
        >
          <nav className="nav-drawer__panel">
            <div className="nav-drawer__head">
              <img src="/maxx-ortho-logo.png" alt="Maxx Orthopedics" />
              <button type="button" className="nav-drawer__close" aria-label="Close menu" onClick={() => setDrawerOpen(false)}>×</button>
            </div>
            <Link href={routes.courses} className="nav-drawer__link" aria-current={section === routes.courses ? "page" : undefined} onClick={() => setDrawerOpen(false)}>My courses</Link>
            <div className="nav-drawer__label">Admin</div>
            {ADMIN_SECTIONS.map(({ href, label }) => (
              <Link key={href} href={href} className="nav-drawer__link" aria-current={section === href ? "page" : undefined} onClick={() => setDrawerOpen(false)}>{label}</Link>
            ))}
          </nav>
        </dialog>
      )}
    </header>
  );
}
