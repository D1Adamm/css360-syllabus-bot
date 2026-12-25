import { Command } from '../../components/model/Command';
import { LinkButton } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { Icon } from '../../components/ui/Icon';
import { useTodo } from '../../hooks/useTodo';
import { todoHeading } from '../../lib/todo';

/** "until 4:15 PM", or nothing when the time is not known. */
function untilText(until: string | null): string {
  const date = new Date(until ?? '');
  return Number.isNaN(date.getTime())
    ? ''
    : ` until ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

/**
 * The administrator's first page: what needs somebody, most urgent first, each
 * with the one button that goes there. A course that needs nothing is not here.
 */
export function ToDoPage() {
  const { state, retry } = useTodo();

  if (state.status === 'loading') {
    return (
      <p className="ui-text-muted" role="status">
        Checking every course…
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <ErrorState
        title="The courses could not be loaded"
        message="Try again in a moment. If this stays, the class server needs a look."
        onRetry={retry}
      />
    );
  }

  const { items, unread, server, gpu } = state;
  const down = server === 'down';
  const running = server === 'ok' && unread.length === 0 && !items.some((item) => item.fault);

  return (
    <div>
      <h1 className="ui-page-header__title">
        {items.length === 0 && unread.length > 0 ? 'Not every course could be checked' : todoHeading(items.length + (down ? 1 : 0))}
      </h1>

      {(items.length > 0 || down) && (
        <ul className="todo">
          {down && (
            <li>
              <span className="todo__mark" aria-hidden="true">
                <Icon name="warning" size={22} />
              </span>
              <div className="todo__text">
                <h2>The Fine-Tuned answers are not working in any course</h2>
                <p>Type this on the class server. It says what is wrong.</p>
                <Command label="check the Fine-Tuned service">./scripts/aiswe_finetuned.sh check</Command>
              </div>
            </li>
          )}
          {items.map((item) => (
            <li key={item.id}>
              <span className="todo__mark" aria-hidden="true">
                {typeof item.mark === 'number' ? item.mark : <Icon name={item.mark} size={22} />}
              </span>
              <div className="todo__text">
                <h2>
                  {typeof item.mark === 'number' && <span className="ui-visually-hidden">{item.mark} </span>}
                  {item.text}
                </h2>
                <p>{item.course}</p>
              </div>
              <LinkButton variant={item === items[0] && !down ? 'primary' : 'secondary'} to={item.to}>
                {item.action}
                <span className="ui-visually-hidden">, {item.course}</span>
              </LinkButton>
            </li>
          ))}
        </ul>
      )}

      {unread.length > 0 && (
        <p className="todo__line" data-problem="true" role="status">
          <Icon name="warning" size={18} />
          {unread.join(', ')} could not be checked. The page tries again every minute.
        </p>
      )}
      {server === 'unknown' && (
        <p className="todo__line" data-problem="true" role="status">
          <Icon name="warning" size={18} />
          The Fine-Tuned service could not be checked. The page tries again every minute.
        </p>
      )}
      {running && (
        <p className="todo__line">
          <Icon name="success" size={18} />
          Everything is running.
        </p>
      )}
      {gpu && (
        <p className="todo__line">
          <Icon name="server" size={18} />
          The class is on the GPU{untilText(gpu.until)}.
        </p>
      )}
    </div>
  );
}
