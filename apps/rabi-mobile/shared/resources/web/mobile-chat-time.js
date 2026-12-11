function mobileChatDay(date) {
  return [date.getFullYear(), date.getMonth(), date.getDate()].join("/");
}

function mobileChatTimeFormatter(now) {
  const today = mobileChatDay(now);
  const previousDay = new Date(now);
  previousDay.setDate(now.getDate() - 1);
  const yesterday = mobileChatDay(previousDay);
  const twoDigits = value => String(value).padStart(2, "0");
  return date => {
    const dateKey = mobileChatDay(date);
    const time = `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
    if (dateKey === today) return time;
    if (dateKey === yesterday) return `昨天 ${time}`;
    const year = date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}/`;
    return `${year}${twoDigits(date.getMonth() + 1)}/${twoDigits(date.getDate())} ${time}`;
  };
}
