# pi-square

This context defines the language of the pi-square extension package: the tools that it gives to a Pi session.

## Language

### Tooling

**Extension tool**:
A model-callable tool that pi-square registers in a session. It is not a Pi built-in; Pi's built-in tools stay Pi-owned.
_Avoid_: custom tool, plugin, native tool

**Retired tool**:
A tool, command, module, asset, or configuration section that a major release deletes completely, including its code, dependencies, tests, and documented rules. A retired name stays invalid rather than becoming an alias.
_Avoid_: deprecated tool, disabled tool, legacy tool
