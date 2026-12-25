import { Link, useLocation } from 'react-router-dom';
import { Icon } from '../components/ui/Icon';
import { isCurrent, type NavItem } from './navigation';

/** Menu links. The highlight behind the current one belongs to the caller. */
export function NavList({ items, icons = true }: { items: NavItem[]; icons?: boolean }) {
  const { pathname } = useLocation();
  return (
    <ul className="menu-list">
      {items.map((item) => {
        const current = isCurrent(item, pathname);
        return (
          <li key={item.to}>
            <Link
              to={item.to}
              className="menu-link"
              data-current={current}
              aria-current={current ? 'page' : undefined}
            >
              {icons && <Icon name={item.icon} size={20} />}
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
