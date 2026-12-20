10 rem c64 ultimate uci hangman demo
20 rem load"demo2.prg",8 then run from net_test.d64
30 if peek(49152)<>76 then load"net-lib.prg",8,1
40 if peek(49164)<>76 then load"net-lib.prg",8,1
50 dim tk$(10),ha$(3)
52 ha$(0)=chr$(209):ha$(1)=chr$(221):ha$(2)=chr$(206):ha$(3)=chr$(205)
60 ses$=""
100 sys 49152
110 if peek(51712)<>0 then goto 900
190 rem edit line 200 to use your own server address and tcp port
200 h$="129.146.30.108":pt=19832
210 if h$="" then input "server ip or host";h$
220 if len(h$)<1 or len(h$)>63 then print "bad server address":end
230 if pt<1 or pt>65535 then print "bad server port":end
240 poke 51714,0
250 poke 51715,pt-256*int(pt/256):poke 51716,int(pt/256)
260 poke 51719,len(h$)
270 for i=1 to len(h$):poke 51727+i,asc(mid$(h$,i,1)):next
290 print:print "server ";h$;":";mid$(str$(pt),2)
300 print:print "type quit to end, new starts a new game"
305 aa=0:bb=0
310 m$="":input "you ";m$
315 if m$="" then 300
320 if m$="quit" then end
325 if m$="new" then print "starting a new hangman ..":out$="HANGMAN:NEW"
330 if m$<>"quit" and m$<>"new" then out$=ses$ + ":HANGMAN:" + m$
340 if len(out$)>126 then print "max 126 characters":goto 310
350 sys 49155
360 if peek(51712)<>0 then goto 900
400 poke 51717,len(out$)
410 for i=1 to len(out$):poke 51967+i,asc(mid$(out$,i,1)):next
420 sys 49161
430 if peek(51712)<>0 then goto 900
500 bt=ti
510 dt=ti-bt:if dt<0 then dt=dt+5184000
520 if dt>600 then goto 900
530 sys 49164:er=peek(51712)
540 if er=1 then goto 510
550 if er=128 then print "bad crc, retry message":goto 650
560 if er<>0 then goto 900
570 rl=peek(51718)
575 res$=""
580 for i=0 to rl-1
582   b=peek(52224+i)
585   if b=95 then b=164
586   res$=res$+chr$(b)
590 next i
595 print
600 gosub 1000
605 ses$=tk$(0):hit$=tk$(3):win$=tk$(4)
610 if win$="lose" then bb=6:gosub 2000:print "you lost.. word was " + hit$:goto 650
620 if win$="win" then print "you won!":goto 300
630 if aa=0 then print "word is" + str$(len(hit$)) + " long.":aa=1
632 rem print win$
635 bb=6-int(val(win$))
640 print hit$
645 gosub 2000
650 sys 49158
660 if peek(51712)<>0 then goto 910
665 if win$="lose" then goto 300
670 goto 310
900 sys 49158
910 print "no uci / offline":end
1000 rem tokenizer
1010 n=0: w$=""
1020 for i=1 to len(res$)
1030 c$=mid$(res$,i,1)
1040 if c$=":" then tk$(n)=w$: n=n+1: w$="": goto 1060
1050 w$=w$+c$
1060 next i
1070 tk$(n)=w$: n=n+1
1080 return
2000 rem print hangman
2010 print " "+ha$(1)
2015 if bb=0 then return
2020 print " "+ha$(0)
2030 if bb=1 then return
2040 l$=" ":r$=" "
2050 if bb>=3 then l$=ha$(2)
2060 if bb>=4 then r$=ha$(3)
2070 print l$+ha$(1)+r$
2080 if bb=5 then print ha$(2)
2090 if bb=6 then print ha$(2)+" "+ha$(3)
2100 return
