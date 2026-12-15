# FAQ

## A menu is missing

The sidebar shows only pages your account may open. Ask an administrator to grant the page permission on your role; see [Access control](/help/docs/access-control).

## No models are available in Playground

Check that the router reports models or that an installed provider publishes targets. Use the provider's catalog or management link when available; see [Deploying models](/help/docs/deploy).

## A target is unavailable

The provider reports that the target is not ready. Open its detail link when available and follow the provider's troubleshooting documentation.

## The Playground reports a gateway error

| Message | What to do |
|---|---|
| no llm backend configured | the console was installed without a gateway; an operator sets `playground.gateway` in the chart |
| the gateway rejected the credentials | wrong gateway key; check the Secret referenced by the entrypoint auth in the site profile |
| no permission on the llm backend | the role needs get and create on `backends/llm` |
| the gateway is unreachable | its address did not resolve or the service is down; contact an operator |

## A program gets 401

The API key is missing, wrong, expired or deleted. Check it on [API Keys](/router/api-keys) and create a new one if needed.

## Forgotten password

Ask an administrator. Once signed in, you can change your password any time from the avatar menu.
