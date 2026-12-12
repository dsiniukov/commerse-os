import logging

# Attributes every LogRecord has. Anything else came from `extra=` and is appended.
_STANDARD = set(logging.LogRecord("", 0, "", 0, "", None, None).__dict__) | {
    "message",
    "asctime",
    "taskName",
}


class ExtraFormatter(logging.Formatter):
    """Append `extra={...}` fields as key=value so order ids and attempts reach the log."""

    def format(self, record: logging.LogRecord) -> str:
        line = super().format(record)
        extras = {key: value for key, value in record.__dict__.items() if key not in _STANDARD}
        if not extras:
            return line
        suffix = " ".join(f"{key}={value}" for key, value in sorted(extras.items()))
        if "\n" in line:
            head, _, tail = line.partition("\n")
            return f"{head} {suffix}\n{tail}"
        return f"{line} {suffix}"


def configure_logging() -> None:
    root = logging.getLogger()
    if any(isinstance(handler.formatter, ExtraFormatter) for handler in root.handlers):
        return
    handler = logging.StreamHandler()
    handler.setFormatter(ExtraFormatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    root.addHandler(handler)
    root.setLevel(logging.INFO)
