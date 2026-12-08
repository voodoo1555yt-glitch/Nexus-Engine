import { useEffect } from "react";
import { useSession } from "../session";
import { useAsync } from "../ui";

/** Select one of the projects the user can access. */
export function ProjectPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { client, guard } = useSession();
  const list = useAsync(() => guard(client.projects.list({ limit: 100 })), []);
  const projects = list.data?.data ?? [];
  useEffect(() => {
    if (!value && projects.length) onChange(projects[0].id);
  }, [value, projects, onChange]);
  if (list.data && !projects.length) return <span className="muted">No projects yet. <a href="#/projects">Create one first →</a></span>;
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Project">
      {projects.map((p) => (
        <option key={p.id} value={p.id}>{p.name} ({p.slug})</option>
      ))}
    </select>
  );
}
