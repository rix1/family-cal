import { UnsubscribePage } from "@/components/UnsubscribePage.tsx";
import { unsubscribeHandlers } from "@/lib/unsubscribe_route.ts";
import { define } from "@/utils.ts";

export const handlers = unsubscribeHandlers("newsletter");

export default define.page<typeof handlers>(({ data }) => (
  <UnsubscribePage from="newsletter" done={data.done} />
));
