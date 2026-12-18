import { RouteNotFound } from '@/components/RouteErrorBoundary';

export default function ProjectNotFound() {
  return <RouteNotFound scope="project" resourceLabel="Project" />;
}
