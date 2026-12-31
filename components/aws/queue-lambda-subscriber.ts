import { ComponentResourceOptions, Input, Output } from "@pulumi/pulumi";
import { BloodComponent, registerHelper } from "../blood";
import { Function, FunctionArgs } from "./function.js";
import { QueueSubscriberArgs } from "./queue";
import { lambda } from "@pulumi/aws";
import { functionBuilder } from "./helpers/function-builder";

export interface Args extends QueueSubscriberArgs {
  /**
   * The queue to use.
   */
  queue: Input<{
    /**
     * The ARN of the queue.
     */
    arn: Input<string>;
  }>;
  /**
   * The subscriber function.
   */
  subscriber: Input<string | FunctionArgs>;
  /**
   * [Transform](/docs/components#transform) how this component creates its underlying
   * resources.
   */
  transform?: QueueSubscriberArgs["transform"];
}

/**
 * The `QueueLambdaSubscriber` component is internally used by the `Queue` component to
 * add a consumer to [Amazon SQS](https://aws.amazon.com/sqs/).
 *
 * :::note
 * This component is not intended to be created directly.
 * :::
 *
 * You'll find this component returned by the `subscribe` method of the `Queue` component.
 */
export class QueueLambdaSubscriber extends BloodComponent {
  constructor(name: string, args: Args, opts?: ComponentResourceOptions) {
    super(__pulumiType, name, args, opts);
  }

  /**
   * The underlying [resources](/docs/components/#nodes) this component creates.
   */
  public get nodes() {
    const self = this;
    return {
      /**
       * The Lambda function that'll be notified.
       */
      get function(): Output<Function> {
        return self.run("function");
      },
      /**
       * The Lambda event source mapping.
       */
      eventSourceMapping: this.run<lambda.EventSourceMapping>("mapping"),
    };
  }
}

const __pulumiType = "sst:aws:QueueLambdaSubscriber";
// @ts-expect-error
QueueLambdaSubscriber.__pulumiType = __pulumiType;
registerHelper("functionBuilder", functionBuilder);
