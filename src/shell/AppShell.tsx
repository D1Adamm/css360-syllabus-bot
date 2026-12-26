import { useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Icon } from '../components/ui/Icon';
import { SlidingHighlight } from '../components/ui/SlidingHighlight';
import { useSession } from '../context/SessionContext';
import { isAdminPreview, isAnonymous, roleForSession } from '../context/session';
import { useKeepClosedInView } from '../hooks/useKeepClosedInView';
import { useCourseMetadata } from '../hooks/useCourseMetadata';
import { useIsPhone } from '../hooks/useIsPhone';
import { formatCourseCode } from '../lib/courseLabels';
import { getCourseIdFromPathname } from '../lib/courseRoutes';
import {
  getRoleAreaFromPathname,
  loginPath,
  professorCourseHomePath,
  roleHomePath,
} from '../lib/roleRoutes';
import { AccountMenu } from './AccountMenu';
import { CourseIdentity } from './CourseIdentity';
import { courseNavItems, topNavItems } from './navigation';
import { NavList } from './NavList';
import { PageSwap } from './PageSwap';
import { ThemeSwitch } from './ThemeSwitch';
import './shell.css';

const MENU_CLOSED_KEY = 'sml.menuClosed';

function readMenuClosed(): boolean {
  try {
    return window.localStorage.getItem(MENU_CLOSED_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberMenuClosed(closed: boolean) {
  try {
    window.localStorage.setItem(MENU_CLOSED_KEY, closed ? '1' : '0');
  } catch {
    // Remembering is a nicety; the menu still opens and closes.
  }
}

/**
 * The frame around every page: the menu, and the page beside it.
 *
 * What the menu lists comes from who is signed in, except on the student pages,
 * where staff see what a student sees. Nothing here is a permission: the route
 * guards decide what renders, and the backend decides what it can fetch.
 *
 * The menu is one panel that slides closed, on a computer and on a phone. On a
 * phone it starts closed, behind the one button in the bar at the top.
 */
export function AppShell() {
  const { pathname, key } = useLocation();
  const navigate = useNavigate();
  const { state, session, signOut } = useSession();
  const phone = useIsPhone();

  const asStudent = getRoleAreaFromPathname(pathname) === 'student';
  const role = asStudent ? 'student' : roleForSession(session);
  const courseId = getCourseIdFromPathname(pathname);
  const { state: metadataState, metadata } = useCourseMetadata(courseId);

  const top = topNavItems(role);
  const course = courseId ? courseNavItems(role, courseId) : [];
  const home = roleHomePath(role);

  // Closed on a computer is a choice that lasts; the phone panel always starts closed.
  const [closed, setClosed] = useState(readMenuClosed);
  const [panelOpen, setPanelOpen] = useState(false);
  const open = phone ? panelOpen : !closed;
  const openButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);

  function setOpen(next: boolean) {
    moveFocus.current = true;
    if (phone) {
      setPanelOpen(next);
    } else {
      setClosed(!next);
      rememberMenuClosed(!next);
    }
  }

  // The button pressed goes away with the panel's state; its partner takes the focus.
  useEffect(() => {
    if (moveFocus.current) {
      moveFocus.current = false;
      (open ? closeButton : openButton).current?.focus();
    }
  }, [open]);

  // The key changes with every press of a link, also of the one for the page that is open.
  useEffect(() => {
    setPanelOpen(false);
  }, [key]);

  useEffect(() => {
    if (!phone || !panelOpen) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        moveFocus.current = true;
        setPanelOpen(false);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [phone, panelOpen]);

  useKeepClosedInView();

  async function handleSignOut() {
    await signOut();
    navigate(loginPath(), { replace: true });
  }

  // Nobody is signed in, or nobody knows yet: there is nothing to put in a menu.
  // The pages that let somebody in never have one. Getting it halfway through
  // would start the page again, and use a link or a code a second time.
  if (state.status !== 'ready' || isAnonymous(session) || /^\/(login|join|invite)(\/|$)/.test(pathname)) {
    return (
      <div className="ui-root shell shell--bare">
        <SkipLink />
        <header className="bare-bar">
          <Link to="/" className="brand">
            Syllabus Model Lab
          </Link>
        </header>
        <main id="main-content" className="shell-main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    );
  }

  const identity = {
    name: metadata?.name,
    title: metadata?.title,
    term: metadata?.term,
    loading: metadataState.status === 'loading',
  };

  return (
    <div
      className="ui-root shell"
      data-menu={open ? 'open' : 'closed'}
      data-role={role}
    >
      <SkipLink />

      {phone && (
        <header className="phone-bar">
          <Link to={home} className="brand">
            Syllabus Model Lab
            {courseId && identity.name && <small>{formatCourseCode(identity.name)}</small>}
          </Link>
          <button
            ref={openButton}
            type="button"
            className="menu-toggle"
            aria-label="Open menu"
            aria-expanded={open}
            onClick={() => setOpen(true)}
          >
            <Icon name="panel" size={20} />
          </button>
        </header>
      )}

      <div className="menu-scrim" aria-hidden="true" onClick={() => setOpen(false)} />
      <aside className="menu" inert={!open} aria-label="Menu">
        <div className="menu__panel">
          <div className="menu__head">
            <Link to={home} className="brand">
              Syllabus Model Lab
            </Link>
            <button
              ref={closeButton}
              type="button"
              className="menu-toggle"
              aria-label="Close menu"
              onClick={() => setOpen(false)}
            >
              <Icon name="panel" size={20} />
            </button>
          </div>
          <div className="menu__items">
            <SlidingHighlight watch={`${pathname} ${identity.loading}`} />
            <nav aria-label="Main">
              <NavList items={top} />
            </nav>
            {course.length > 0 && (
              <div className="menu-group">
                <CourseIdentity {...identity} />
                <nav aria-label="This course">
                  <NavList items={course} />
                </nav>
              </div>
            )}
          </div>
          <ThemeSwitch />
          {session.user && (
            <AccountMenu user={session.user} onSignOut={() => void handleSignOut()} />
          )}
        </div>
      </aside>

      {!phone && (
        <button
          ref={openButton}
          type="button"
          className="menu-toggle menu-toggle--open"
          aria-label="Open menu"
          inert={open}
          onClick={() => setOpen(true)}
        >
          <Icon name="panel" size={20} />
        </button>
      )}

      <div className="shell-page">
        {asStudent && courseId && session.user && (
          <div className="as-student">
            <p>
              You are looking at this as a student.
              {isAdminPreview(session, courseId) && ' Nothing you send is saved.'}
            </p>
            <Link to={professorCourseHomePath(courseId)} className="ui-button ui-button--sm">
              Back to the course
            </Link>
          </div>
        )}
        <main id="main-content" className="shell-main" tabIndex={-1}>
          <PageSwap path={pathname}>
            <Outlet />
          </PageSwap>
        </main>
      </div>
    </div>
  );
}

function SkipLink() {
  return (
    <a className="ui-skip-link" href="#main-content">
      Skip to content
    </a>
  );
}
