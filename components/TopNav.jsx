"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { initial } from "@/lib/people";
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
  if (pathname.startsWith(routes.courses) || pathname.startsWith("/certificates")) return routes.courses;
  if (pathname.startsWith("/profile/") && !pathname.startsWith(routes.profile(viewerId))) return routes.people;
  return "";
}

// `profile` is the signed-in viewer ({ id, full_name, role }) from requireViewer().
export default function TopNav({ profile }) {
  const router = useRouter();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const section = currentSection(pathname, profile?.id);
  const admin = isAdmin(profile?.role);

  // While the side menu is open the page behind it doesn't scroll, and Esc closes it.
  useEffect(() => {
    if (!drawerOpen) return;
    const closeOnEscape = (event) => { if (event.key === "Escape") setDrawerOpen(false); };
    document.addEventListener("keydown", closeOnEscape);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      document.body.style.overflow = "";
    };
  }, [drawerOpen]);
  const [hidden, setHidden] = useState(false);
  const accountRef = useRef(null);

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

  useEffect(() => {
    function closeMenu(event) {
      if (event.key === "Escape" || (event.type === "pointerdown" && !accountRef.current?.contains(event.target))) {
        setMenuOpen(false);
      }
    }

    document.addEventListener("pointerdown", closeMenu);
    document.addEventListener("keydown", closeMenu);
    return () => {
      document.removeEventListener("pointerdown", closeMenu);
      document.removeEventListener("keydown", closeMenu);
    };
  }, []);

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
          {isAdmin(profile?.role) && (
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
              onClick={() => setMenuOpen((open) => !open)}
            >
              {initial(profile?.full_name)}
            </button>
            {menuOpen && (
              <div className="site-nav__menu">
                <div className="site-nav__menu-name">
                  <span>{profile?.full_name || "User"}</span>
                  <small>{ROLE_LABELS[profile?.role] || "Learner"}</small>
                </div>
                {profile?.id && (
                  <Link href={routes.profile(profile.id)} className="site-nav__menu-link" onClick={() => setMenuOpen(false)}>
                    <span aria-hidden="true">○</span> View profile
                  </Link>
                )}
                <button type="button" className="site-nav__menu-link is-signout" onClick={signOut}>
                  <span aria-hidden="true">↗</span> Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      {/* Rendered into <body>: the bar's blur would otherwise trap a full-screen panel inside it. */}
      {drawerOpen && createPortal(
        <div className="nav-drawer" role="dialog" aria-modal="true" aria-label="Menu">
          <button type="button" className="nav-drawer__backdrop" aria-label="Close menu" onClick={() => setDrawerOpen(false)} />
          <nav className="nav-drawer__panel">
            <div className="nav-drawer__head">
              <img src="/maxx-ortho-logo.png" alt="Maxx Orthopedics" />
              <button type="button" className="nav-drawer__close" aria-label="Close menu" onClick={() => setDrawerOpen(false)} autoFocus>×</button>
            </div>
            <Link href={routes.courses} className="nav-drawer__link" aria-current={section === routes.courses ? "page" : undefined} onClick={() => setDrawerOpen(false)}>My courses</Link>
            <div className="nav-drawer__label">Admin</div>
            {ADMIN_SECTIONS.map(({ href, label }) => (
              <Link key={href} href={href} className="nav-drawer__link" aria-current={section === href ? "page" : undefined} onClick={() => setDrawerOpen(false)}>{label}</Link>
            ))}
          </nav>
        </div>,
        document.body,
      )}
    </header>
  );
}
