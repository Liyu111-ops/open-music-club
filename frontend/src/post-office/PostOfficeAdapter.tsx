import { useEffect, useRef } from 'react'
import type { SearchItem } from '../../shared/music.ts'
import { mountPostOfficePage } from './post-office-page.ts'

type Props = {
  active: boolean
  role?: 'user' | 'admin'
  play: (song: SearchItem) => Promise<void> | void
  enqueue: (song: SearchItem) => void
}

// 邮局页面是原生 TS 挂载式的：React 只负责创建宿主、控制显隐与销毁。
export default function PostOfficeAdapter({ active, role = 'user', play, enqueue }: Props) {
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!host.current) return
    const page = mountPostOfficePage(host.current, { play, enqueue, role })
    return () => page.destroy()
  }, [play, enqueue, role])

  useEffect(() => {
    const element = host.current?.querySelector<HTMLElement>('.post-office-page')
    if (!element) return
    element.hidden = !active
    element.inert = !active
  }, [active])

  return <div ref={host} />
}
