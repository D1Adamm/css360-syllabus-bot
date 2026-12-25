import { LinkButton } from './ui/Button';

/** A page that cannot be shown: what is wrong, and one button that leads somewhere that works. */
export function ProblemPage({
  title,
  message,
  to = '/',
  action = 'Go to your start page',
  children,
}: {
  title: string;
  message: string;
  to?: string;
  action?: string;
  /** In place of the button. */
  children?: React.ReactNode;
}) {
  return (
    <div className="door">
      <h1 className="ui-page-header__title">{title}</h1>
      <p className="lead">{message}</p>
      {children ?? (
        <LinkButton to={to} variant="primary">
          {action}
        </LinkButton>
      )}
    </div>
  );
}
