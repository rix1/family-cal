import { UnsubscribePage } from "@/components/UnsubscribePage.tsx";
import { unsubscribeHandlers } from "@/lib/unsubscribe_route.ts";
import { define } from "@/utils.ts";

export const handlers = unsubscribeHandlers("reminders");

export default define.page<typeof handlers>(({ data }) => (
  <UnsubscribePage from="reminders" done={data.done} />
));
