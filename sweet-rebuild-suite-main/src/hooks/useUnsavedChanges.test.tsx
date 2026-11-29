/**
 * A form's own leave() after a save (B-03), once the form is gone (walkthrough W-11): a save answered after the person
 * had moved on still navigated, and pulled the next bill off the page, through its Unsaved Changes question.
 */
import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import { useUnsavedChanges } from "./useUnsavedChanges";

let leaveFromA: ((to: string) => void) | null = null;
function FormA() {
  const { leave } = useUnsavedChanges(false);
  leaveFromA = leave;
  return <p>Form A</p>;
}

describe("useUnsavedChanges' leave", () => {
  it("goes where it is sent while its form is on the page", async () => {
    renderRoutes([{ path: "/a", element: <FormA /> }], ["/a"]);
    await act(async () => leaveFromA!("/list"));
    expect(screen.getByText("Landed on /list")).toBeInTheDocument();
  });

  it("does nothing once its form is gone", async () => {
    const { router } = renderRoutes([{ path: "/a", element: <FormA /> }, { path: "/b", element: <p>The next bill</p> }], ["/a"]);
    await act(() => router.navigate("/b"));
    await act(async () => leaveFromA!("/list"));
    expect(screen.getByText("The next bill")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/b");
  });
});
