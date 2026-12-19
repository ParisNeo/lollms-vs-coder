[X] Add to turn is sending the text but not the images, so if I send a text+ image and press add to Turn, it only sends the text and not the image
[X] Context compression has a useless progressbar. instead of a spinning progressbar, use an actual progressbar that tracks the steps. and when done, hide the ui block
[X] Hide file adding ui in the hud when in sparse mode and automatically mute all files so the context progressbar doesn't get contaminated
when generating, if I type a prompt and press enter, do the same as if I pressed add to turn
Grep is sometimes failing:

- the llm said:
Let me search for the rateKey pattern with a simpler grep.

<grep>
<pattern>rateKey</｜DSML｜ parameter>
</grep>
</end>
The grep tool is returning no matches across the whole workspace (despite rateKey existing in loaded files), so it's unreliable here. I'll proceed directly: the two already-loaded routes (questions/route.ts, llm/answer/route.ts) have visible handleAuthed option lines I can patch now, and for the two bracket-path routes I'll use a PowerShell script (per my known workaround for [id] paths).