import { type Todo, useListTodos } from '../todos.openapi.yaml';

const TodoItem = ({ todo }: { todo: Todo }) => <li>{todo.title}</li>;

// The hook comes from the spec itself, with no generated file.
export function OpenTodos() {
  const { data } = useListTodos({ done: false });
  if (!data) return <p>Loading</p>;

  return (
    <ul>
      {data.data.map((todo) => (
        <TodoItem key={todo.id} todo={todo} />
      ))}
    </ul>
  );
}
